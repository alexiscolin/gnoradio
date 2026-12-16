import { track } from "../lib/analytics";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { audioURLs, loadOnAir, loadSchedule } from "../lib/catalog";
import { isDead, markDead } from "../lib/playable";
import { dropBucket, want } from "../lib/refs";
import { errorMessage } from "../lib/format";
import { blockTime } from "../lib/gno";
import type { Catalog, ScheduleEntry } from "../lib/types";
import { jingleURL, playingNow, tail, topOfHour } from "./jingle";

export type Mode = "library" | "live";

/** The note shown when no source of a track answers. */
export const NOT_RESPONDING = "This track isn't responding.";
/** The note shown when the browser refused to start the next entry on its own (iOS wants a tap). */
export const TAP_TO_RESUME = "The radio paused between two tracks. Tap Listen to resume.";
/** The note shown while the device is offline: the radio picks up again with the network. */
export const OFFLINE = "You're offline. The radio comes back with the network.";

// Clock skew: a schedule's now is its last block's time, which lags the chain by
// up to a block, so the largest of the recent samples is the closest. Only the
// last SKEW_SAMPLES count, so a local clock set forward (NTP, sleep) lowers it
// again; a jump of more than SKEW_JUMP seconds restarts the window at once.
const SKEW_SAMPLES = 6;
const SKEW_JUMP = 30;
// One schedule read is one sample: off by up to a block interval (3 s on onyx) plus the RPC's latency. A join
// takes these few more, more than a block apart (RPC status: cheap), so the second it plays at settles in seconds.
const SKEW_PROBES_S = [4, 8, 12];
/** nextSkew adds a sample (chain now minus local now) to the recent ones; the skew is their max. */
export function nextSkew(recent: readonly number[], fresh: number): number[] {
  if (recent.length > 0 && Math.abs(fresh - Math.max(...recent)) > SKEW_JUMP) return [fresh];
  return [...recent, fresh].slice(-SKEW_SAMPLES);
}
const NOT_RESPONDING_AFTER_MS = 6000;

const RESYNC_MS = 5 * 60_000; // the schedule covers an hour; resync also at each entry's end
// A failed read while listening (or waiting for the next entry) is tried again this soon, doubled at each failure
// up to RETRY_MAX_MS, jittered so listeners do not hammer a node that comes back all at once.
const RETRY_MS = 5000;
const RETRY_MAX_MS = 60_000;
const DRIFT_S = 4;
// Playing on the radio, a file more than ALIGN_S off the chain's second is moved back to it: right
// after it starts (the seek on load does not count the buffering after it), then ALIGN_GAP_MS apart
// at most, ALIGN_MAX times per file, so a slow host can never make a stutter loop of it.
const ALIGN_S = 1.5;
const ALIGN_GAP_MS = 20_000;
const ALIGN_MAX = 3;
// No data and no sound for this long while listening: the file is stalled, handled like a failed one
// (next gateway, then on the radio one reload at the chain's second, then the next entry). A file
// that has not answered at all yet gets longer: archive.org takes up to 8 s just to start one.
const STALL_MS = 8000;
const FIRST_BYTE_MS = 20_000;
const FADE_S = 1.2;
// The longest jingle is 12.3 s: past this, a jingle that stalled (a slow archive.org, a tune-in that
// never finished) lets the music back in, never leaving it silent under a clock that runs.
const IDENT_MAX_MS = 16_000;
const IDENT_AGAIN_MS = 10 * 60_000; // resuming the same station sooner skips its jingle
const HOURLY_GAP_MS = 20 * 60_000; // no hourly jingle this soon after another one
const HOURLY_DUCK = 0.25; // the music under the hourly jingle, as a share of the volume
const GAP_JINGLE_S = 3; // a file that ends this long before its slot leaves a gap the station's jingle fills
const WARM_S = 20; // the next entry's file is fetched this long before it airs
// On the radio, a stream that answered then dropped or stalled is loaded again at the chain's second, these many
// seconds apart (the last one repeated) while its entry is on air: a short outage of a host costs seconds, not the track.
const RELOAD_S = [0, 2, 4, 8, 16, 30];

/** A running fade on an element, to volume to: stopFade ends it where it is (its promise still resolves). */
interface Fade { id: number; done: () => void; to: number }
function stopFade(slot: { current: Fade | null }) {
  const f = slot.current;
  if (!f) return;
  window.clearInterval(f.id);
  slot.current = null;
  f.done();
}

/**
 * fade ramps the element's volume to v over FADE_S (timers, so it also ends in a background
 * tab). With a slot, a new fade or stopFade cancels the one before, so no stale ramp drives
 * the volume back after the listener changed mode.
 */
function fade(a: HTMLAudioElement, v: number, slot?: { current: Fade | null }): Promise<void> {
  if (slot) stopFade(slot);
  const from = a.volume;
  const t0 = Date.now();
  return new Promise((done) => {
    const id = window.setInterval(() => {
      const k = Math.min(1, (Date.now() - t0) / (FADE_S * 1000));
      a.volume = from + (v - from) * k;
      if (k === 1) {
        window.clearInterval(id);
        if (slot?.current?.id === id) slot.current = null;
        done();
      }
    }, 40);
    if (slot) slot.current = { id, done, to: v };
  });
}

const STATION_KEY = "gnoradio.station";

/**
 * usePlayer drives one <audio> element in two modes:
 *  - library: an ordered queue the listener controls;
 *  - live: a station's on-chain schedule, joined at the right second.
 */
export function usePlayer(cat: Catalog | null, onMissing?: (trackId: number) => void) {
  const [audio] = useState(() => {
    const a = new Audio();
    a.preload = "auto";
    return a;
  });
  const [mode, setMode] = useState<Mode>("live"); // GnoRadio opens on the radio; Play joins it
  // The station last tuned to, kept in this browser: a reload or a page opened from a link shows it, not Main.
  const [station, setStation] = useState(() => { try { return Number(localStorage.getItem(STATION_KEY)) || 0; } catch { return 0; } });
  const [queue, setQueue] = useState<readonly number[]>([]);
  const [index, setIndex] = useState(0);
  const [current, setCurrent] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [volume, setVolumeState] = useState(() => {
    try {
      const v = Number(localStorage.getItem("gnoradio.volume") ?? "1");
      return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
    } catch {
      return 1;
    }
  });
  const [muted, setMuted] = useState(false);
  const userVolume = useRef(volume);
  // The jingle playing while a tuned-in station loads (goLive), null otherwise.
  const ident = useRef<HTMLAudioElement | null>(null);
  const lastIdent = useRef({ station: -1, at: 0 });
  const lastHourly = useRef(-1);
  // Read in goLive without making it change (and re-tune) whenever the catalog grows.
  const catalog = useRef(cat);
  catalog.current = cat;
  userVolume.current = volume;
  const [entries, setEntries] = useState<readonly ScheduleEntry[]>([]);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const [error, setError] = useState("");
  const failNote = useRef(0); // the pending "not responding" note, dropped if sound comes back
  // Chain clock minus local clock, seconds: the max of the recent samples (nextSkew), steady
  // between syncs instead of re-drawn at each one.
  const skew = useRef(0);
  const skewSamples = useRef<number[]>([]);
  // The next sync, timed for the end of the entry on air: a pick cuts or shortens it for everyone.
  const endTimer = useRef(0);
  const syncSeq = useRef(0); // drops stale schedule responses
  const failedReads = useRef(0); // schedule reads failed in a row: the retry's backoff
  const pendingSeek = useRef<(() => void) | null>(null);
  const sources = useRef<{ urls: readonly string[]; i: number }>({ urls: [], i: 0 }); // gateway fallbacks
  const skips = useRef(0); // dead tracks skipped in a row
  const loadedId = useRef(0); // the track whose file the element holds (current may run ahead of it while paused)
  const hourly = useRef<HTMLAudioElement | null>(null); // the hourly jingle playing over the music
  const gotMeta = useRef(false); // some source of this load answered: an error after that is the network, not a dead file
  const aligned = useRef({ n: 0, at: 0 }); // drift corrections of the file loaded (ALIGN_MAX), and the last one's time
  const audioFade = useRef<Fade | null>(null); // the main element's running fade
  const warmTimer = useRef(0);
  const reloadTimer = useRef(0); // the next reload of a dropped stream (RELOAD_S)
  const heard = useRef(0); // the last track whose file answered or stalled: a failure of it later is the network, not the file
  const originOf = (id: number): string => catalog.current?.byId.get(id)?.origin ?? "";
  const awaiting = useRef(0); // the Jamendo pointer whose stream URL is being fetched
  const loadRef = useRef<(id: number, at?: number, autoplay?: boolean, live?: boolean, retried?: boolean) => void>(() => undefined);
  const warmed = useRef<HTMLAudioElement | null>(null); // the next track's file, fetched ahead
  // A track the schedule names that the catalog in memory does not hold yet (published since it
  // loaded): asked for once (onMissing), then played when the catalog brings it.
  const missing = useRef<{ id: number; autoplay: boolean } | null>(null);
  // A Jamendo track whose meta failed (no stream yet): played as soon as a later refetch brings its stream.
  const noSource = useRef<{ id: number; autoplay: boolean } | null>(null);
  const onMissingRef = useRef(onMissing);
  onMissingRef.current = onMissing;
  // The station's schedule was read at least once since tuning in: "Nothing on air" is then a fact, not a wait.
  const [synced, setSynced] = useState(false);

  // Latest values for event listeners, so they never read stale state.
  // True between a play and a pause: decides whether a gateway fallback resumes playback.
  const wantsPlay = useRef(false);
  // The radio stopped without the listener (the file ended before its slot, or failed twice):
  // the next entry plays on its own, at its second. A play or leaving the radio clears it.
  const rejoin = useRef(false);
  const [rejoining, setRejoining] = useState(false); // rejoin, for the UI: the radio is on, between two entries
  const holdRejoin = useCallback((on: boolean) => { rejoin.current = on; setRejoining(on); }, []);
  // A play() the browser refused (no gesture: iOS) while the radio rejoined on its own: say so, never a silent "on".
  const refused = useCallback((err: unknown) => {
    // A newer load (or a pause) cut that play short: the state is the newer one's, a stale rejection must not clear it.
    if ((err as { name?: unknown } | null)?.name === "AbortError") return;
    setPlaying(false);
    setBuffering(false);
    if (!rejoin.current || (err as { name?: unknown } | null)?.name !== "NotAllowedError") return;
    holdRejoin(false);
    syncSeq.current++; // the radio waits for the tap: a sync in flight (playHeld's confirmation) must not play() again
    setError(TAP_TO_RESUME);
  }, [holdRejoin]);
  const latest = useRef({ mode, station, queue, index, current });
  latest.current = { mode, station, queue, index, current };

  const chainNow = useCallback(() => Date.now() / 1000 + skew.current, []);
  const probes = useRef<number[]>([]);
  /** probeClock takes SKEW_PROBES_S clock samples after tuning in to st (3 requests a join, none after). */
  const probeClock = useCallback((st: number) => {
    probes.current.forEach((id) => { window.clearTimeout(id); });
    probes.current = SKEW_PROBES_S.map((s) => window.setTimeout(() => {
      if (latest.current.mode !== "live" || latest.current.station !== st) return;
      void blockTime().then((bt) => {
        const before = skew.current;
        skewSamples.current = nextSkew(skewSamples.current, bt - Date.now() / 1000);
        skew.current = Math.max(...skewSamples.current);
        // The chain's second moved: the file may re-align now rather than after the gap between two corrections.
        if (Math.abs(skew.current - before) > ALIGN_S) aligned.current = { ...aligned.current, at: 0 };
      }, () => undefined);
    }, s * 1000));
  }, []);

  // live: at is a chain-time offset read now; the seek adds the time the file took to load.
  const load = useCallback(
    (trackId: number, at = 0, autoplay = true, live = false, retried = false) => {
      const t = catalog.current?.byId.get(trackId);
      window.clearTimeout(failNote.current);
      setError("");
      setCurrent(trackId);
      if (!t) {
        // Unknown here: never leave the old track playing as if it were on air.
        audio.pause();
        loadedId.current = 0;
        if (missing.current?.id !== trackId) onMissingRef.current?.(trackId);
        missing.current = { id: trackId, autoplay };
        return;
      }
      missing.current = null;
      noSource.current = null;
      const urls = audioURLs(t);
      const src = urls[0];
      if (src === undefined) {
        // Nothing of this track can sound yet: never leave the file before it (another station's) playing under its name.
        audio.pause();
        loadedId.current = 0;
        // A Jamendo stream comes with its bucket's meta (/api/meta): not there yet, fetch it and play then.
        if (!retried && t.audio.startsWith("jamendo:")) {
          const t0 = Date.now();
          awaiting.current = trackId;
          if (autoplay) setBuffering(true);
          void want([{ id: trackId }]).finally(() => {
            if (awaiting.current !== trackId) return; // the listener moved on meanwhile
            awaiting.current = 0;
            loadRef.current(trackId, at + (live ? (Date.now() - t0) / 1000 : 0), autoplay, live, true);
          });
          return;
        }
        setBuffering(false);
        track("player_issue", { kind: "no_source", origin: t.origin });
        setError("This track has no playable source.");
        if (t.audio.startsWith("jamendo:")) noSource.current = { id: trackId, autoplay };
        return;
      }
      awaiting.current = 0;
      sources.current = { urls, i: 0 };
      // A load of the file already there fires no new loadedmetadata: keep what it answered.
      if (audio.src !== src) {
        audio.src = src;
        gotMeta.current = false;
      }
      loadedId.current = trackId;
      aligned.current = { n: 0, at: 0 };
      if (pendingSeek.current) audio.removeEventListener("loadedmetadata", pendingSeek.current);
      pendingSeek.current = null;
      const t0 = Date.now();
      const seek = () => {
        pendingSeek.current = null;
        const to = at + (live ? (Date.now() - t0) / 1000 : 0);
        if (to > 0) audio.currentTime = to;
      };
      if (audio.readyState >= HTMLMediaElement.HAVE_METADATA) seek();
      else {
        pendingSeek.current = seek;
        audio.addEventListener("loadedmetadata", seek, { once: true });
      }
      if (autoplay) {
        // archive.org takes 2 to 8 s to start a file: the dial shows it loading until sound comes.
        setBuffering(true);
        audio.play().then(() => { setPlaying(true); }, refused);
      }
    },
    [audio, refused],
  );
  loadRef.current = load;

  /** dropWarm forgets the next file fetched ahead (warmUp): its timer, and its download if it began. */
  const dropWarm = useCallback(() => {
    window.clearTimeout(warmTimer.current);
    warmed.current?.removeAttribute("src");
    warmed.current?.load(); // without a source, load() aborts the fetch
    warmed.current = null;
  }, []);

  /** stopLive ends what the radio had running: a pending sync, a fade, the tune-in jingle, the next file's warm-up. */
  const stopLive = useCallback(() => {
    syncSeq.current++;
    dropWarm();
    awaiting.current = 0;
    holdRejoin(false);
    window.clearTimeout(endTimer.current);
    stopFade(audioFade);
    ident.current?.pause();
    ident.current = null;
    hourly.current?.pause();
    hourly.current = null;
    audio.volume = userVolume.current;
  }, [audio, dropWarm, holdRejoin]);

  // ---- library ----

  // A list plays without its known-dead tracks, from the first live one at or after start
  // (a dead track's own button is disabled); a list with nothing live plays nothing.
  const playList = useCallback(
    (ids: readonly number[], start = 0) => {
      const live = ids.filter((id) => !isDead(catalog.current?.byId.get(id)));
      const first = [...ids.slice(start), ...ids.slice(0, start)].find((id) => live.includes(id));
      if (first === undefined) return;
      const c = catalog.current;
      track("listen", { mode: "library", genre: c?.genres.find((g) => g.id === c.byId.get(first)?.genre)?.name ?? "" });
      stopLive();
      latest.current = { ...latest.current, mode: "library" };
      setMode("library");
      setQueue(live);
      setIndex(live.indexOf(first));
      load(first);
    },
    [load, stopLive],
  );

  const step = useCallback(
    (delta: 1 | -1) => {
      const { mode: m, queue: q, index: i } = latest.current;
      if (m === "live" || q.length === 0) return;
      if (delta === -1 && audio.currentTime > 5) {
        audio.currentTime = 0;
        return;
      }
      const n = (i + delta + q.length) % q.length;
      const id = q[n];
      if (id === undefined) return;
      setIndex(n);
      load(id);
    },
    [audio, load],
  );

  // ---- live ----

  /**
   * warmUp fetches track id's file ahead into a spare element, once per file (a second fetch of the same file
   * makes Chromium's cache wait for the first: 15 s of silence). A Jamendo pointer gets its stream first (meta).
   */
  const warmUp = useCallback((id: number, fetchMeta: boolean) => {
    const t = catalog.current?.byId.get(id);
    if (!t) return;
    const src = audioURLs(t)[0];
    if (src === undefined) {
      // The meta's answer hands a new catalog: warm from it a moment later.
      const seq = syncSeq.current; // a station change or Stop meanwhile (stopLive, a new sync) drops it
      if (fetchMeta && t.audio.startsWith("jamendo:")) void want([{ id }]).then(() => { if (seq === syncSeq.current) warmTimer.current = window.setTimeout(() => { warmUp(id, false); }, 500); });
      return;
    }
    if (audio.src === src || warmed.current?.src === src) return;
    const a = new Audio();
    a.preload = "auto";
    a.src = src;
    warmed.current = a;
  }, [audio]);

  /**
   * playHeld loads, at its second, the entry the schedule already read has on air now, when the element holds
   * another track that no longer sounds (or barely: a longer tail gets syncLive's fade). Returns that entry's end.
   */
  const playHeld = useCallback((): number | undefined => {
    const now = chainNow();
    const e = entriesRef.current.find((x) => now >= x.start && now < x.end);
    if (e && loadedId.current !== e.track && catalog.current?.byId.has(e.track) && (audio.paused || audio.ended || !(audio.duration - audio.currentTime > FADE_S))) load(e.track, now - e.start, true, true);
    return e?.end;
  }, [audio, chainNow, load]);

  // syncLive through a ref, for the end-of-entry timer it sets itself.
  const syncRef = useRef<(st: number, autoplay: boolean) => Promise<void>>(() => Promise.resolve());
  const syncLive = useCallback(
    async (st: number, autoplay: boolean) => {
      const seq = ++syncSeq.current;
      window.clearTimeout(endTimer.current);
      try {
        const s = await loadSchedule(st);
        // Ignore a response that arrived after the listener changed station or mode.
        if (seq !== syncSeq.current || latest.current.mode !== "live" || latest.current.station !== st) return;
        failedReads.current = 0;
        setSynced(true);
        const fresh = s.now - Date.now() / 1000;
        skewSamples.current = nextSkew(skewSamples.current, fresh);
        skew.current = Math.max(...skewSamples.current);
        const now = chainNow();
        let e = s.entries.find((x) => now >= x.start && now < x.end);
        // ponytail: onyx's catalog/v1 leaves Audius and Jamendo pointers out of ScheduleJSON (they store no
        // title; fixed in catalog PlayableTitle for the next release). A hole now is filled from StationsJSON,
        // which has them; drop this once the deployed realms carry the fix.
        if (!e) {
          const on = await loadOnAir(st).catch(() => undefined);
          if (seq !== syncSeq.current) return;
          const d = on && on.track > 0 ? catalog.current?.byId.get(on.track)?.duration ?? 0 : 0;
          if (on && d > on.offset) {
            const start = now - on.offset;
            const next = s.entries.find((x) => x.start > now)?.start ?? Infinity;
            e = { track: on.track, title: "", start, end: Math.min(start + d, next), offset: 0, queued: on.queued, by: "", note: "" };
          }
        }
        // A pick took the air mid-song: the old track fades out (from where it is), the pick in.
        const fadeOut = !!e && loadedId.current !== e.track && !audio.paused && audio.duration - audio.currentTime > FADE_S;
        // Any other path brings the music back: a sync this one replaced may have left a fade-out running or the
        // volume at 0. A fade back up is let run; a jingle sounding owns the volume (it fades the music back itself).
        if (!fadeOut && !ident.current && !hourly.current && audioFade.current?.to !== userVolume.current) {
          stopFade(audioFade);
          audio.volume = userVolume.current;
        }
        setEntries(e && !s.entries.includes(e) ? [e, ...s.entries] : s.entries);
        // Sync again when this entry ends (or the next one starts, in a gap): a pick that cut
        // the track on air switches every listener on time, not only the one who picked.
        const switchAt = e?.end ?? s.entries.find((x) => x.start > now)?.start;
        // Warm the next track's file WARM_S before it airs, so the change is not a few seconds of silence.
        const upcoming = s.entries.find((x) => x.start >= (e?.end ?? now) && x.start > now);
        window.clearTimeout(warmTimer.current);
        if (upcoming) warmTimer.current = window.setTimeout(() => { warmUp(upcoming.track, true); }, Math.max(0, upcoming.start - now - WARM_S) * 1000);
        if (switchAt !== undefined) {
          endTimer.current = window.setTimeout(() => {
            const l = latest.current;
            skips.current = 0; // a new entry: its own silent retry, whatever the one before used
            if (l.mode !== "live" || l.station !== st) return;
            const on = !audio.paused || rejoin.current;
            // The next entry from the schedule already read, at once: the read below only confirms it.
            if (on && navigator.onLine) playHeld();
            void syncRef.current(st, on);
          }, Math.max(0.5, switchAt - now) * 1000);
        }
        if (!e) {
          // Nothing on air this second: wait for the next entry rather than play it early.
          setError(""); // an empty station is not an error: the player says "Nothing on air yet"
          return;
        }
        setError("");
        // Paused or never played: show what is on air, download nothing until Listen.
        if (!autoplay && audio.paused && !audio.ended) {
          setCurrent(e.track);
          if (!catalog.current?.byId.has(e.track) && missing.current?.id !== e.track) {
            missing.current = { id: e.track, autoplay: false };
            onMissingRef.current?.(e.track);
          }
          return;
        }
        // The file ended before its slot (a duration typed a little long): wait for the next
        // entry (under the station's jingle if the gap is long, onEnd); play() on an ended
        // element would start it again from 0.
        if (audio.ended && loadedId.current === e.track) return;
        const at = Math.max(0, now - e.start);
        if (fadeOut) {
          await fade(audio, 0, audioFade);
          if (seq !== syncSeq.current) {
            // Replaced during the fade: never leave the music at 0 for a sync that may not fade it in.
            if (!audioFade.current && !ident.current && !hourly.current) audio.volume = userVolume.current;
            return;
          }
          load(e.track, at + FADE_S, autoplay, true);
          if (!ident.current) void fade(audio, userVolume.current, audioFade);
        } else if (loadedId.current !== e.track || !audio.src || Math.abs(audio.currentTime - at) > DRIFT_S) load(e.track, at, autoplay, true);
        else if (autoplay && audio.paused) audio.play().then(() => { setPlaying(true); }, refused);
        // Tuning in: the track, already playing silently in sync, comes in under the jingle's end.
        const j = ident.current;
        if (j) {
          await tail(j, FADE_S);
          await playingNow(audio);
          if (ident.current !== j) return;
          ident.current = null;
          void fade(j, 0).then(() => { j.pause(); });
          void fade(audio, userVolume.current, audioFade);
        }
      } catch (err) {
        if (seq !== syncSeq.current) return;
        // No schedule: never leave the music silenced under a jingle that has nothing to hand over to.
        stopFade(audioFade);
        ident.current?.pause();
        ident.current = null;
        audio.volume = userVolume.current;
        setError(navigator.onLine ? errorMessage(err) : OFFLINE);
        // Listening, or waiting for the next entry (rejoin): one failed read (offline at a track change) must not
        // leave the radio without a timer until the 5-minute resync.
        if (rejoin.current || wantsPlay.current) {
          // The RPC down: the schedule already read plays on, each entry at its second, until it runs out.
          const heldEnd = navigator.onLine ? playHeld() : undefined;
          const untilHeld = heldEnd === undefined ? Infinity : (heldEnd - chainNow()) * 1000 + 100;
          const wait = Math.min(untilHeld, Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** failedReads.current++) * (0.5 + Math.random() / 2));
          window.clearTimeout(endTimer.current);
          endTimer.current = window.setTimeout(() => {
            const l = latest.current;
            if ((rejoin.current || wantsPlay.current) && l.mode === "live" && l.station === st) void syncRef.current(st, true);
          }, wait);
        }
      }
    },
    [audio, chainNow, load, playHeld, refused, warmUp],
  );
  syncRef.current = syncLive;

  const goLive = useCallback(
    (st: number) => {
      track("listen", { mode: "live", station: catalog.current?.stations.find((x) => x.id === st)?.name ?? `#${String(st)}` });
      const same = st === latest.current.station && latest.current.mode === "live"; // entries read are this station's
      if (st !== latest.current.station) setSynced(false);
      if (!same) dropWarm(); // the file warmed ahead is the old station's
      stopFade(audioFade);
      setMode("live");
      setStation(st);
      try { localStorage.setItem(STATION_KEY, String(st)); } catch { /* private mode */ }
      setError("");
      latest.current = { ...latest.current, mode: "live", station: st };
      probeClock(st);
      // The station's jingle, only from a listener's click (never on load), while the track loads.
      ident.current?.pause();
      ident.current = null;
      hourly.current?.pause(); // a jingle over the music or filling a gap is the old station's
      hourly.current = null;
      audio.volume = userVolume.current; // a replaced jingle's silence ends with it (a new one re-zeroes below)
      const c = catalog.current;
      const on = c?.stations.find((x) => x.id === st);
      const name = on?.name;
      const genre = c?.genres.find((g) => g.id === c.byId.get(on?.now.track ?? 0)?.genre)?.name;
      if (name && !audio.muted && userVolume.current > 0 && (!("userActivation" in navigator) || navigator.userActivation.isActive)) {
        const j = new Audio(jingleURL(name, genre));
        j.volume = userVolume.current;
        ident.current = j;
        lastIdent.current = { station: st, at: Date.now() };
        audio.volume = 0;
        void j.play().catch(() => { if (ident.current === j) { ident.current = null; audio.volume = userVolume.current; } });
        window.setTimeout(() => {
          if (ident.current !== j) return;
          ident.current = null;
          j.pause();
          void fade(audio, userVolume.current, audioFade);
        }, IDENT_MAX_MS);
      }
      // Sound within the click (see toggle): what plays, else the station's track on air from the
      // catalog, so the first Listen works before the schedule is read; syncLive then aligns it.
      // The schedule already read for this station (a paused tab shows it without loading it) beats the
      // catalog's snapshot, which may be a cached one from an earlier visit.
      const now = chainNow();
      const read = same ? entriesRef.current.find((x) => now >= x.start && now < x.end) : undefined;
      // Only a file the station has on air now is kept: coming from the library or another station,
      // the old file (loadedId) is the wrong music, never resumed.
      const onAir = read?.track ?? (same ? latest.current.current : on?.now.track);
      if (audio.src && loadedId.current === onAir) {
        // The file on air ended before its slot: the radio waits for the next entry, never replays this one from 0.
        if (audio.ended) holdRejoin(true);
        else {
          if (read) audio.currentTime = now - read.start; // not the old place the pause left: syncLive would jump there later
          void audio.play().catch(() => undefined);
        }
      }
      else if (read) load(read.track, now - read.start, true, true);
      else if (on?.now.track) load(on.now.track, on.now.offset);
      else { audio.pause(); loadedId.current = 0; } // nothing known on air yet: syncLive loads it, the old file stays silent
      void syncLive(st, true);
    },
    [audio, chainNow, dropWarm, holdRejoin, load, probeClock, syncLive],
  );

  /** overJingle plays station st's jingle (Main's after the genre of track next) over the music, lowered under it. */
  const overJingle = useCallback((st: number, next: number) => {
    const c = catalog.current;
    const name = c?.stations.find((x) => x.id === st)?.name;
    if (!name) return;
    const j = new Audio(jingleURL(name, c.genres.find((g) => g.id === c.byId.get(next)?.genre)?.name));
    j.volume = userVolume.current;
    lastIdent.current = { station: st, at: Date.now() };
    hourly.current = j;
    void j.play().then(() => {
      if (hourly.current !== j) return; // the listener left the radio meanwhile
      void fade(audio, userVolume.current * HOURLY_DUCK, audioFade);
      void tail(j, FADE_S).then(() => {
        if (hourly.current !== j) return;
        hourly.current = null;
        void fade(audio, userVolume.current, audioFade);
      });
    }, () => undefined);
  }, [audio]);

  // Top of the hour: at the first track change after :00, the station's jingle plays over the
  // change. The music keeps its place, only lowered under it, and the chain clock picks the
  // moment, so every listener hears it together. Once an hour, never just after a tune-in.
  useEffect(() => {
    if (mode !== "live" || !playing) return;
    const id = window.setInterval(() => {
      const change = topOfHour(entries, chainNow());
      if (!change) return;
      const hour = Math.floor(change.start / 3600);
      if (lastHourly.current === hour || ident.current || audio.muted || Date.now() - lastIdent.current.at < HOURLY_GAP_MS) return;
      lastHourly.current = hour;
      overJingle(station, change.track);
    }, 1000);
    return () => { window.clearInterval(id); };
  }, [audio, chainNow, entries, mode, overJingle, playing, station]);

  // Show what is on air as soon as the catalog is there, without autoplay (browsers block it anyway).
  const primed = useRef(false);
  useEffect(() => {
    if (!cat || primed.current) return;
    primed.current = true;
    // A kept station that no longer plays anything (or no longer exists): Main.
    if (latest.current.station !== 0 && !cat.stations.some((s) => s.id === latest.current.station && s.tracks > 0)) { latest.current = { ...latest.current, station: 0 }; setStation(0); }
    if (latest.current.mode === "live" && latest.current.current === 0) void syncLive(latest.current.station, false);
  }, [cat, syncLive]);

  // The catalog brought a track the schedule asked for: play it now, at the right second on the radio.
  useEffect(() => {
    const m = missing.current;
    if (!m || !cat?.byId.has(m.id)) return;
    missing.current = null;
    if (latest.current.mode === "live") void syncLive(latest.current.station, m.autoplay);
    else load(m.id, 0, m.autoplay);
  }, [cat, load, syncLive]);

  // The meta's background retry (lib/refs.ts) brought the stream of the track that had none: play it now,
  // at the chain's second on the radio (the named catalog changes with every answer).
  useEffect(() => {
    const w = noSource.current;
    const t = w && cat?.byId.get(w.id);
    if (!w || !t || audioURLs(t).length === 0 || latest.current.current !== w.id) return;
    noSource.current = null;
    if (latest.current.mode === "live") void syncLive(latest.current.station, w.autoplay);
    else load(w.id, 0, w.autoplay);
  }, [cat, load, syncLive]);

  /** resync re-reads the live schedule without interrupting playback (after a Queue, say). */
  const resync = useCallback(() => {
    if (latest.current.mode === "live") void syncLive(latest.current.station, !audio.paused || rejoin.current);
  }, [audio, syncLive]);

  useEffect(() => {
    if (mode !== "live") return;
    const id = window.setInterval(() => { if (!document.hidden) void syncLive(station, !audio.paused || rejoin.current); }, RESYNC_MS);
    // A background tab's timers are throttled or frozen: coming back, read what is on air now.
    const onBack = () => { if (!document.hidden) void syncLive(station, !audio.paused || rejoin.current); };
    // Offline: say so while listening; back online: read what is on air now, not at the next retry.
    const onOffline = () => { if (!audio.paused || rejoin.current) setError(OFFLINE); };
    const onOnline = () => { setError((e) => (e === OFFLINE ? "" : e)); onBack(); };
    document.addEventListener("visibilitychange", onBack);
    window.addEventListener("pageshow", onBack);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onBack);
      window.removeEventListener("pageshow", onBack);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [audio, mode, station, syncLive]);

  // ---- element events ----

  useEffect(() => {
    const onEnd = () => {
      if (latest.current.mode !== "live") { step(1); return; }
      // The file ran out before its slot (a duration listed long): the next entry still starts at
      // its second for everyone; a gap of seconds gets the station's jingle instead of dead air.
      holdRejoin(true);
      const now = chainNow();
      const e = entriesRef.current.find((x) => now >= x.start && now < x.end && x.track === loadedId.current);
      if (e && e.end - now >= GAP_JINGLE_S && !ident.current && !hourly.current && !audio.muted) {
        overJingle(latest.current.station, entriesRef.current.find((x) => x.start >= e.end)?.track ?? 0);
      }
      void syncLive(latest.current.station, true);
    };
    let stall = 0; // the stall timer while listening with neither sound nor data
    const disarm = () => { window.clearTimeout(stall); stall = 0; };
    const fail = (stalled: boolean) => {
      disarm();
      // Try the next gateway (IPFS has several) at the same position before giving up.
      const s = sources.current;
      const nextURL = s.urls[s.i + 1];
      if (nextURL !== undefined) {
        const t0 = Date.now();
        const live = latest.current.mode === "live";
        // On the radio the place is the chain's, not the failed element's (0 if it never got metadata).
        const now = chainNow();
        const onAir = live ? entriesRef.current.find((x) => now >= x.start && now < x.end && x.track === loadedId.current) : undefined;
        const at = onAir ? now - onAir.start : audio.currentTime;
        sources.current = { urls: s.urls, i: s.i + 1 };
        audio.src = nextURL;
        // Same place on the next gateway (plus the switch time on the radio), dropped by the next load().
        if (pendingSeek.current) audio.removeEventListener("loadedmetadata", pendingSeek.current);
        const seek = () => {
          pendingSeek.current = null;
          const to = at + (live ? (Date.now() - t0) / 1000 : 0);
          if (to > 0) audio.currentTime = to;
        };
        pendingSeek.current = seek;
        audio.addEventListener("loadedmetadata", seek, { once: true });
        // Resume only if the listener was playing (a primed, paused station stays silent).
        if (wantsPlay.current) void audio.play().catch(() => undefined);
        return;
      }
      // On the radio, a stream that drops (a CDN hiccup, a rate limit) is tuned again once,
      // silently, before the listener is told anything. One that answered before (or stalled) is the
      // network: tuned again at RELOAD_S intervals while its entry is on air, every gateway each time.
      // The element keeps a failed or stalled src: drop it, so the reload sets it again at the chain's second.
      if (stalled) heard.current = loadedId.current;
      const transient = heard.current === loadedId.current;
      if (latest.current.mode === "live" && (skips.current === 0 || transient)) {
        const st = latest.current.station;
        const wait = (RELOAD_S[Math.min(skips.current, RELOAD_S.length - 1)] ?? 30) * 1000;
        skips.current++;
        // A Jamendo URL is signed and may have expired: the reload takes a fresh one (dropBucket acts once).
        if (transient && audio.src.includes("jamendo.com")) { dropBucket(loadedId.current); void want([{ id: loadedId.current }]); }
        audio.removeAttribute("src");
        if (!transient) { void syncLive(st, wantsPlay.current); return; } // the one silent reload, at once
        // The radio stays on meanwhile (Chromium pauses an element on a network error): Stop ends the wait.
        if (wantsPlay.current || rejoin.current) holdRejoin(true);
        if (skips.current > 1) {
          // Say it if no sound came back within 6 s (onSound drops the note).
          window.clearTimeout(failNote.current);
          failNote.current = window.setTimeout(() => { setError(NOT_RESPONDING); }, NOT_RESPONDING_AFTER_MS);
        }
        window.clearTimeout(reloadTimer.current);
        reloadTimer.current = window.setTimeout(() => {
          // The listener stopped or moved on meanwhile; the entry's end timer takes the next one.
          if (!rejoin.current || latest.current.mode !== "live" || latest.current.station !== st) return;
          void syncLive(st, true);
        }, wait);
        return;
      }
      // Every source failed and none ever answered for this load: the track is dead, its buttons
      // grey out everywhere. One that answered then dropped is the network, not the file.
      // A Jamendo stream is a signed URL that may have expired: forget the bucket's meta once, the next want() fetches it again.
      // A stall is the network or a slow host, never proof of a dead file.
      if (stalled) { /* nothing learnt */ } else if (audio.src.includes("jamendo.com")) { dropBucket(loadedId.current); void want([{ id: loadedId.current }]); } else if (!gotMeta.current) { markDead(loadedId.current); track("player_issue", { kind: "dead", origin: originOf(loadedId.current) }); }
      // Every source failed: stop, and in an album or playlist go on with the next track
      // (twice in a row at most: more is the network, not the files). The note stays until sound.
      // On the radio, a listener who was listening gets the next entry on its own.
      if (latest.current.mode === "live") holdRejoin(wantsPlay.current);
      audio.pause();
      setPlaying(false);
      setBuffering(false);
      const { mode: m, queue: q } = latest.current;
      if (m === "library" && q.length > 1 && skips.current < Math.min(q.length, 2)) {
        skips.current++;
        step(1);
      }
      // Say it only if no sound came back within 6 s: a short drop is not worth a red line.
      window.clearTimeout(failNote.current);
      failNote.current = window.setTimeout(() => { setError(NOT_RESPONDING); track("player_issue", { kind: "not_responding", origin: originOf(loadedId.current) }); }, NOT_RESPONDING_AFTER_MS);
    };
    const onErr = () => { fail(false); };
    // Stalled means the clock did not move for the whole wait: WebKit says waiting or stalled while it still
    // plays from its buffer, and a reload then would cut a healthy stream.
    // Radio only: an album or playlist buffers through a stall instead of skipping the track.
    const arm = () => {
      disarm();
      if (audio.paused || latest.current.mode !== "live") return;
      const t = audio.currentTime;
      // More than a jitter (WebKit's currentTime differs at every read, stalled too): the clock really moved.
      stall = window.setTimeout(() => { if (Math.abs(audio.currentTime - t) > 0.5) arm(); else fail(true); }, audio.readyState >= HTMLMediaElement.HAVE_METADATA ? STALL_MS : FIRST_BYTE_MS);
    };
    const onProgress = () => { if (stall) arm(); }; // data still coming: slow, not stalled
    const onPause = () => { disarm(); wantsPlay.current = false; setPlaying(false); setBuffering(false); };
    const onPlay = () => { arm(); wantsPlay.current = true; holdRejoin(false); setPlaying(true); };
    // On the radio, keep the file at the chain's second (ALIGN_S): the seek on load misses the buffering after it.
    const onTime = () => {
      const a = aligned.current;
      if (latest.current.mode !== "live" || audio.paused || audio.seeking || a.n >= ALIGN_MAX || Date.now() - a.at < ALIGN_GAP_MS) return;
      const now = chainNow();
      const e = entriesRef.current.find((x) => now >= x.start && now < x.end && x.track === loadedId.current);
      const to = e ? now - e.start : NaN;
      if (!(to < audio.duration) || Math.abs(audio.currentTime - to) <= ALIGN_S) return;
      aligned.current = { n: a.n + 1, at: Date.now() };
      audio.currentTime = to;
    };
    const onSound = () => {
      disarm();
      skips.current = 0;
      window.clearTimeout(failNote.current);
      setError((e) => (e === NOT_RESPONDING || e === TAP_TO_RESUME ? "" : e));
    };
    // waiting: the buffer ran out; playing/canplay: sound again. Not stalled: WebKit fires it while it plays on.
    const onWait = () => { if (audio.paused) return; setBuffering(true); if (!stall) arm(); };
    const onFlow = () => { setBuffering(false); };
    const onMeta = () => { gotMeta.current = true; heard.current = loadedId.current; };
    audio.addEventListener("loadedmetadata", onMeta);
    audio.addEventListener("progress", onProgress);
    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("waiting", onWait);
    audio.addEventListener("playing", onFlow);
    audio.addEventListener("playing", onSound);
    audio.addEventListener("canplay", onFlow);
    audio.addEventListener("ended", onEnd);
    audio.addEventListener("error", onErr);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("play", onPlay);
    return () => {
      disarm();
      audio.removeEventListener("progress", onProgress);
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("loadedmetadata", onMeta);
      audio.removeEventListener("ended", onEnd);
      audio.removeEventListener("error", onErr);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("waiting", onWait);
      audio.removeEventListener("playing", onFlow);
      audio.removeEventListener("playing", onSound);
      audio.removeEventListener("canplay", onFlow);
    };
  }, [audio, chainNow, holdRejoin, overJingle, step, syncLive]);

  useEffect(
    () => () => {
      window.clearTimeout(failNote.current);
      window.clearTimeout(endTimer.current);
      window.clearTimeout(reloadTimer.current);
      window.clearTimeout(warmTimer.current);
      probes.current.forEach((id) => { window.clearTimeout(id); });
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    },
    [audio],
  );

  const toggle = useCallback(() => {
    const { mode: m, station: st, current: cur } = latest.current;
    if (cur === 0) {
      if (m === "live") goLive(st);
      else if (cat?.tracks.length) playList(cat.tracks.map((t) => t.id));
      return;
    }
    // Stop is silence: the music, a jingle over it or filling a gap, and the radio's wait for its next entry.
    // An element whose source failed is not paused (the button says Listen): pressing it then is Listen, not Stop.
    if ((!audio.paused && !audio.error) || rejoin.current) {
      syncSeq.current++; // a sync in flight (a track change mid-fade) must not load and play after Stop
      holdRejoin(false);
      ident.current?.pause();
      ident.current = null;
      hourly.current?.pause();
      hourly.current = null;
      stopFade(audioFade);
      audio.volume = userVolume.current;
      audio.pause();
      return;
    }
    // On the radio, listening is tuning in (jingle, then what is on air now), unless this
    // station's jingle played moments ago: then the radio just comes back at once. A file that
    // ended before its slot is never played again from 0: goLive waits for the next entry.
    if (m === "live" && (audio.ended || !(lastIdent.current.station === st && Date.now() - lastIdent.current.at < IDENT_AGAIN_MS))) {
      goLive(st);
      return;
    }
    // play() inside the click itself: after the network wait, browsers
    // (Safari first) no longer count it as a user gesture and refuse it.
    void audio.play().catch(() => undefined);
    if (m === "live") void syncLive(st, true);
  }, [audio, cat, goLive, holdRejoin, playList, syncLive]);

  const seek = useCallback(
    (frac: number) => {
      const t = cat?.byId.get(latest.current.current);
      if (!t || latest.current.mode === "live") return;
      const total = Number.isFinite(audio.duration) ? audio.duration : t.duration;
      audio.currentTime = Math.min(Math.max(frac, 0), 1) * total;
    },
    [audio, cat],
  );

  const next = useCallback(() => { step(1); }, [step]);
  const prev = useCallback(() => { step(-1); }, [step]);
  /** toLibrary stops the radio: what was on air becomes a local queue of one, paused. */
  const toLibrary = useCallback(() => {
    stopLive();
    audio.pause();
    setMode("library");
    setError("");
    const cur = latest.current.current;
    if (cur && latest.current.mode === "live") {
      setQueue([cur]);
      setIndex(0);
    }
  }, [audio, stopLive]);

  // ---- volume ----

  useEffect(() => {
    audio.volume = volume;
    audio.muted = muted;
    // A jingle sounding (a tune-in, the hour's, a gap's) follows them too.
    for (const j of [ident.current, hourly.current]) if (j) { j.volume = volume; j.muted = muted; }
  }, [audio, volume, muted]);
  const setVolume = useCallback((v: number) => {
    const x = Math.min(1, Math.max(0, v));
    setVolumeState(x);
    setMuted(false);
    try { localStorage.setItem("gnoradio.volume", String(x)); } catch { /* private mode */ }
  }, []);
  const toggleMute = useCallback(() => { setMuted((m) => !m); }, []);

  /** nudge moves the playhead by seconds (Library only: live follows the chain). */
  const nudge = useCallback((by: number) => {
    if (latest.current.mode === "live" || !Number.isFinite(audio.duration)) return;
    audio.currentTime = Math.min(audio.duration, Math.max(0, audio.currentTime + by));
  }, [audio]);

  return useMemo(
    // playing: sound is on, a gap between two entries included (rejoin): the button stops it.
    () => ({ audio, mode, station, queue, index, current, playing: playing || rejoining, buffering, volume, muted, entries, error, synced, chainNow, playList, goLive, resync, toggle, seek, nudge, next, prev, toLibrary, setVolume, toggleMute }),
    [audio, mode, station, queue, index, current, playing, rejoining, buffering, volume, muted, entries, error, synced, chainNow, playList, goLive, resync, toggle, seek, nudge, next, prev, toLibrary, setVolume, toggleMute],
  );
}

// The position each element last reported: WebKit returns a slightly different currentTime at every
// read while playing, so a live read as the snapshot makes React re-render forever (error #185).
const shown = new WeakMap<HTMLAudioElement, number>();
/**
 * usePosition subscribes to the playback position on its own, so only the
 * components that show it re-render ~4 times a second, not the whole app.
 */
export function usePosition(audio: HTMLAudioElement): number {
  return useSyncExternalStore(
    (onChange) => {
      const on = () => { shown.set(audio, audio.currentTime); onChange(); };
      audio.addEventListener("timeupdate", on);
      audio.addEventListener("emptied", on);
      return () => {
        audio.removeEventListener("timeupdate", on);
        audio.removeEventListener("emptied", on);
      };
    },
    () => {
      if (!shown.has(audio)) shown.set(audio, audio.currentTime);
      return shown.get(audio) ?? 0;
    },
  );
}

export type Player = ReturnType<typeof usePlayer>;
