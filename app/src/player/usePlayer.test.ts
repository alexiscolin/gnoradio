import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Catalog, Schedule } from "../lib/types";
import { NOT_RESPONDING, OFFLINE, TAP_TO_RESUME, nextSkew, usePlayer, usePosition } from "./usePlayer";
import { isDead, markDead, resetPlayable } from "../lib/playable";

// The chain's schedule, read at each sync: a pick (track 2) cut the track on air (track 1) at T0 + 5.
// The fake clocks start at T0, never at the real time the test runs: a slow run (CPU load) must not eat the slot's seconds.
const T0 = Math.floor(Date.now() / 1000);
const schedule = (): Schedule => ({
  station: 0,
  now: Math.floor(Date.now() / 1000),
  entries: [
    { track: 1, title: "On air", start: T0 - 100, end: T0 + 5, offset: 0, queued: false, by: "", note: "" },
    { track: 2, title: "The pick", start: T0 + 5, end: T0 + 200, offset: 0, queued: true, by: "g1someone", note: "" },
  ],
});
// A slot nothing can play leaves a gap: the next entry starts at T0 + 3.
const gapped = (): Schedule => ({
  station: 0,
  now: Math.floor(Date.now() / 1000),
  entries: [{ track: 2, title: "After the gap", start: T0 + 3, end: T0 + 200, offset: 0, queued: false, by: "", note: "" }],
});
let next = schedule;
const loadSchedule = vi.fn(() => Promise.resolve(next()));
let onAir: { track: number; offset: number; queued: boolean } | undefined;
vi.mock("../lib/catalog", () => ({
  loadOnAir: () => Promise.resolve(onAir),
  loadSchedule: () => loadSchedule(),
  // A Jamendo pointer has a source only once its meta brought the stream (lib/refs want).
  audioURLs: (t: { audio: string; alt?: string }) =>
    t.audio.startsWith("jamendo:") ? (stream ? [stream] : []) : t.alt ? [t.audio, t.alt] : [t.audio],
}));
const blockTime = vi.fn(() => Promise.resolve(Date.now() / 1000));
vi.mock("../lib/gno", async (orig) => ({ ...(await orig<object>()), blockTime: () => blockTime() }));
let stream = "";
let metaUp = true; // false: /api/meta fails, want() brings no stream
let dropped = 0; // dropBucket calls: a Jamendo stream's meta asked again
vi.mock("../lib/refs", () => ({
  want: () => { if (metaUp) stream = "https://prod-1.storage.jamendo.com/?trackid=9"; return Promise.resolve(); },
  dropBucket: () => { dropped++; },
}));

afterEach(() => {
  vi.useRealTimers();
  loadSchedule.mockClear();
  next = schedule;
});

const cat = {
  byId: new Map([1, 2].map((id) => [id, { id, audio: `https://media.example/${String(id)}.mp3`, duration: 300 }])),
  tracks: [], stations: [{ id: 0, name: "Main", now: { track: 1, offset: 0 } }], genres: [],
} as unknown as Catalog;

describe("usePlayer live", () => {
  it("switches every listener at the end of the entry on air, not only the picker", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: T0 * 1000 });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    const { result } = renderHook(() => usePlayer(cat));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(result.current.current).toBe(1);
    expect(loadSchedule).toHaveBeenCalledTimes(1);
    // The old file is far from its end (no "ended" event): only the entry's end can switch it.
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(loadSchedule).toHaveBeenCalledTimes(2);
    expect(result.current.current).toBe(2);
  });

  it("waits for the first entry's start instead of playing it early", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: T0 * 1000 });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    next = gapped;
    const { result } = renderHook(() => usePlayer(cat));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(result.current.current).toBe(0);
    await act(() => vi.advanceTimersByTimeAsync(4000));
    expect(result.current.current).toBe(2);
  });
});

describe("usePlayer live, review fixes", () => {
  const fake = () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: T0 * 1000 });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  };
  it("a paused tab shows what is on air without downloading it", async () => {
    fake();
    const { result } = renderHook(() => usePlayer(cat));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(result.current.current).toBe(1);
    expect(result.current.audio.getAttribute("src")).toBeNull();
    expect(result.current.synced).toBe(true);
  });
  it("asks for a scheduled track the catalog does not hold, then plays it once it arrives", async () => {
    fake();
    const onMissing = vi.fn();
    const only1 = { ...cat, byId: new Map([[1, cat.byId.get(1)]]) } as unknown as Catalog;
    const { result, rerender } = renderHook(({ c }) => usePlayer(c, onMissing), { initialProps: { c: only1 } });
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(result.current.current).toBe(2);
    expect(onMissing).toHaveBeenCalledWith(2);
    rerender({ c: cat });
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(loadSchedule.mock.calls.length).toBeGreaterThanOrEqual(3); // re-synced once the track is known
  });
});

describe("usePlayer live, player fixes", () => {
  const fake = (now?: number) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: now ?? T0 * 1000 });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  };
  it("a file that ended before its slot does not silence the radio at the next entry", async () => {
    fake();
    const { result } = renderHook(() => usePlayer(cat));
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { result.current.toggle(); });
    expect(result.current.audio.src).toContain("/1.mp3");
    // An ended element is paused too: the end timer must still load the next entry.
    Object.defineProperty(result.current.audio, "ended", { value: true, configurable: true });
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(result.current.audio.src).toContain("/2.mp3");
  });
  it("Listen loads the track on air, not the old file a paused tab only named", async () => {
    fake();
    const { result } = renderHook(() => usePlayer(cat));
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { result.current.toggle(); });
    expect(result.current.audio.src).toContain("/1.mp3");
    await act(() => vi.advanceTimersByTimeAsync(6000)); // paused: current moves to 2, the file stays 1
    expect(result.current.current).toBe(2);
    expect(result.current.audio.src).toContain("/1.mp3");
    act(() => { result.current.goLive(0); });
    expect(result.current.audio.src).toContain("/2.mp3");
  });
  it("resuming the track on air after a pause seeks to the live place first", async () => {
    fake();
    const { result } = renderHook(() => usePlayer(cat));
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { result.current.toggle(); });
    expect(result.current.audio.src).toContain("/1.mp3");
    act(() => { result.current.toggle(); }); // paused, at the place it stopped
    result.current.audio.currentTime = 1;
    await act(() => vi.advanceTimersByTimeAsync(2000));
    act(() => { result.current.goLive(0); });
    expect(result.current.audio.src).toContain("/1.mp3");
    expect(result.current.audio.currentTime).toBeGreaterThan(95); // T0 - 100 start, about 102 s in
  });
  it("a tune-in jingle replaced without a new one gives the volume back", async () => {
    fake();
    const { result } = renderHook(() => usePlayer(cat));
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { result.current.goLive(0); });
    expect(result.current.audio.volume).toBe(0); // under the jingle
    act(() => { result.current.toggleMute(); }); // no jingle for a muted tune-in
    act(() => { result.current.goLive(0); });
    expect(result.current.audio.volume).toBe(1);
  });
  it("a jingle that stalls never keeps the music silent", async () => {
    fake();
    const { result } = renderHook(() => usePlayer(cat));
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { result.current.goLive(0); });
    expect(result.current.audio.volume).toBe(0); // under the jingle, which never plays to its end here
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(result.current.audio.volume).toBe(1);
  });
  it("plays what the station has on air when the schedule leaves it out (onyx's pointers)", async () => {
    fake();
    next = () => ({ station: 0, now: Math.floor(Date.now() / 1000), entries: [] });
    onAir = { track: 2, offset: 30, queued: false };
    const { result } = renderHook(() => usePlayer(cat));
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { result.current.toggle(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(result.current.current).toBe(2);
    expect(result.current.audio.src).toContain("/2.mp3");
    act(() => { result.current.audio.dispatchEvent(new Event("loadedmetadata")); });
    expect(result.current.audio.currentTime).toBeGreaterThan(25); // at the station's place in the track
    onAir = undefined;
  });
  it("waits for a Jamendo pointer's stream instead of saying it has no source", async () => {
    fake();
    stream = "";
    const jam = { ...cat, byId: new Map([[1, { id: 1, audio: "jamendo:9", duration: 300 }], [2, cat.byId.get(2)]] as never) } as unknown as Catalog;
    const { result } = renderHook(() => usePlayer(jam));
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { result.current.toggle(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(result.current.error).toBe("");
    expect(result.current.audio.src).toContain("jamendo.com");
  });
  it("plays a Jamendo track on air once the meta's background retry brings its stream", async () => {
    fake();
    stream = "";
    metaUp = false;
    const jam = { ...cat, byId: new Map([[1, { id: 1, audio: "jamendo:9", duration: 300 }], [2, cat.byId.get(2)]] as never) } as unknown as Catalog;
    const { result, rerender } = renderHook(({ c }) => usePlayer(c), { initialProps: { c: jam } });
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { result.current.toggle(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(result.current.error).toBe("This track has no playable source.");
    stream = "https://prod-1.storage.jamendo.com/?trackid=9"; // the retry answered: useNamedRefs hands a new catalog
    metaUp = true;
    rerender({ c: { ...jam } });
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(result.current.audio.src).toContain("jamendo.com");
    expect(result.current.error).toBe("");
  });
  it("reads the schedule again when the tab comes back", async () => {
    fake();
    const { result } = renderHook(() => usePlayer(cat));
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { result.current.goLive(0); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    const before = loadSchedule.mock.calls.length;
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(loadSchedule.mock.calls.length).toBeGreaterThan(before);
  });
  it("the next gateway starts at the chain's place, not the failed element's", async () => {
    fake();
    const alt = { ...cat, byId: new Map([[1, { id: 1, audio: "https://media.example/1.mp3", alt: "https://alt.example/1.mp3", duration: 300 }], [2, cat.byId.get(2)]] as never) } as unknown as Catalog;
    const { result } = renderHook(() => usePlayer(alt));
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { result.current.toggle(); });
    await act(() => vi.advanceTimersByTimeAsync(10)); // entries read: track 1 started 100 s ago
    const a = result.current.audio;
    act(() => { a.dispatchEvent(new Event("error")); }); // first gateway, no metadata: currentTime 0
    expect(a.src).toContain("alt.example");
    act(() => { a.dispatchEvent(new Event("loadedmetadata")); });
    expect(a.currentTime).toBeGreaterThan(90);
  });
  it("leaving the radio stops the hourly jingle", async () => {
    const H = Math.floor(Date.now() / 3600_000) * 3600;
    fake((H + 1) * 1000);
    next = () => ({
      station: 0,
      now: Date.now() / 1000,
      entries: [
        { track: 1, title: "A", start: H - 100, end: H, offset: 0, queued: false, by: "", note: "" },
        { track: 2, title: "B", start: H, end: H + 200, offset: 0, queued: false, by: "", note: "" },
      ],
    });
    const paused: HTMLMediaElement[] = [];
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) { paused.push(this); });
    const { result } = renderHook(() => usePlayer(cat));
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { result.current.setVolume(0); }); // no tune-in jingle, so none to mask the hourly one
    act(() => { result.current.toggle(); });
    await act(() => vi.advanceTimersByTimeAsync(300));
    await act(() => vi.advanceTimersByTimeAsync(1100)); // the hourly tick (every second) starts its jingle
    paused.length = 0;
    act(() => { result.current.playList([1], 0); });
    expect(paused.some((a) => a.src.includes("/gnoradio-jingles/"))).toBe(true);
  });
});

describe("usePlayer review fixes", () => {
  const fake = () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: T0 * 1000 });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  };
  it("marks the file that failed dead, not the track a paused tab only named", async () => {
    fake();
    resetPlayable();
    const { result } = renderHook(() => usePlayer(cat));
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { result.current.toggle(); });
    await act(() => vi.advanceTimersByTimeAsync(6000)); // current moves to 2, the element still holds 1
    expect(result.current.current).toBe(2);
    expect(result.current.audio.src).toContain("/1.mp3");
    act(() => { result.current.audio.dispatchEvent(new Event("error")); }); // the radio's silent retry
    act(() => { result.current.audio.dispatchEvent(new Event("error")); });
    expect(isDead(cat.byId.get(1))).toBe(true);
    expect(isDead(cat.byId.get(2))).toBe(false);
  });
  it("tuning in from the library loads the station's track, never resumes the library file", async () => {
    fake();
    resetPlayable();
    const two = { ...cat, stations: [{ id: 0, name: "Main", now: { track: 2, offset: 0 } }] } as unknown as Catalog;
    const { result } = renderHook(() => usePlayer(two));
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { result.current.playList([1], 0); });
    expect(result.current.audio.src).toContain("/1.mp3");
    act(() => { result.current.goLive(0); });
    expect(result.current.audio.src).toContain("/2.mp3");
  });
});

describe("usePlayer live, gap and rejoin", () => {
  const real = (a: HTMLAudioElement) => {
    let paused = true;
    let endedSrc = "";
    Object.defineProperty(a, "paused", { get: () => paused, configurable: true });
    Object.defineProperty(a, "ended", { get: () => endedSrc !== "" && a.src === endedSrc, configurable: true });
    vi.spyOn(a, "play").mockImplementation(() => { if (paused) { paused = false; a.dispatchEvent(new Event("play")); } return Promise.resolve(); });
    vi.spyOn(a, "pause").mockImplementation(() => { if (!paused) { paused = true; a.dispatchEvent(new Event("pause")); } });
    return { end: () => { endedSrc = a.src; paused = true; a.dispatchEvent(new Event("pause")); a.dispatchEvent(new Event("ended")); } };
  };
  // Two stations, so a listener can switch during the gap.
  const two = { ...cat, stations: [...cat.stations, { id: 1, name: "Techno", now: { track: 2, offset: 0 } }] } as unknown as Catalog;
  const mounted: (() => void)[] = [];
  const jingle = (i = 0) => { const j = jingles[i]; if (!j) throw new Error(`no jingle ${String(i)}`); return j; };
  const jingles: HTMLMediaElement[] = [];
  const paused = new Set<HTMLMediaElement>();
  const tuned = async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: T0 * 1000 });
    jingles.length = 0; paused.clear();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) { if (this.src.includes("gnoradio-jingles")) jingles.push(this); return Promise.resolve(); });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) { paused.add(this); });
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    resetPlayable();
    const r = renderHook(() => usePlayer(two));
    mounted.push(r.unmount);
    await act(() => vi.advanceTimersByTimeAsync(100));
    const el = real(r.result.current.audio);
    act(() => { r.result.current.setVolume(0); });
    act(() => { r.result.current.toggle(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    act(() => { r.result.current.setVolume(1); });
    return { ...r, el };
  };
  afterEach(() => { for (const u of mounted.splice(0)) u(); resetPlayable(); }); // an old player must not answer the next test's tab events

  it("R1 a station switch during the gap jingle stops it (no two jingles at once)", async () => {
    const { result, el } = await tuned();
    act(() => { el.end(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    const gap = jingle();
    act(() => { result.current.goLive(1); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(jingles.length).toBe(2); // Techno's tune-in jingle
    expect(paused.has(gap)).toBe(true);
  });
  it("R2 one failed schedule read when the file ends does not silence the radio past the next entry", async () => {
    const { result, el } = await tuned();
    loadSchedule.mockImplementationOnce(() => Promise.reject(new Error("429")));
    act(() => { el.end(); });
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(result.current.audio.src).toContain("/2.mp3");
    expect(result.current.audio.paused).toBe(false);
  });
  it("R3 back on the tab after a failed read: the radio plays again", async () => {
    const { result, el } = await tuned();
    loadSchedule.mockImplementationOnce(() => Promise.reject(new Error("offline")));
    act(() => { el.end(); });
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(result.current.audio.src).toContain("/2.mp3");
    expect(result.current.audio.paused).toBe(false);
  });
  it("R4 mute during the gap jingle silences it", async () => {
    const { result, el } = await tuned();
    act(() => { el.end(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    act(() => { result.current.toggleMute(); });
    const j = jingle();
    expect(j.muted || paused.has(j)).toBe(true);
  });
  it("R5 during the gap jingle the player says playing, and its button does not replay the ended file", async () => {
    const { result, el } = await tuned();
    act(() => { el.end(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(jingles.length).toBe(1);
    expect(result.current.playing).toBe(true); // a jingle is sounding
    const a = result.current.audio;
    const plays = (a.play as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
    act(() => { result.current.toggle(); }); // the listener presses the button (it shows Play)
    expect((a.play as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(plays); // play() on an ended file restarts it from 0
  });
  it("back on the tab during a gap whose read never came back: the entry on air plays", async () => {
    const { result, el } = await tuned();
    loadSchedule.mockImplementationOnce(() => new Promise(() => undefined)); // a frozen background tab: no end timer
    act(() => { el.end(); });
    await act(() => vi.advanceTimersByTimeAsync(6000)); // track 2 airs at T0 + 5
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(result.current.audio.src).toContain("/2.mp3");
    expect(result.current.audio.paused).toBe(false);
  });
  it("the 5-minute resync rejoins too", async () => {
    next = () => { const s = schedule(); return { ...s, entries: s.entries.map((e) => (e.track === 2 ? { ...e, end: T0 + 1000 } : e)) }; };
    const { result, el } = await tuned();
    loadSchedule.mockImplementationOnce(() => new Promise(() => undefined));
    act(() => { el.end(); });
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    expect(result.current.audio.src).toContain("/2.mp3");
    expect(result.current.audio.paused).toBe(false);
  });
  it("retries a failing read with a backoff (5 s, doubled, 60 s at most), one timer at a time, until the listener stops", async () => {
    const { result, el } = await tuned();
    next = () => { throw new Error("offline"); };
    act(() => { el.end(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    const reads = loadSchedule.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(5000));
    // The first retry within 5 s, and one more at T0 + 5: the end of the entry the schedule already read (playHeld).
    expect(loadSchedule.mock.calls.length - reads).toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(295_000));
    const later = loadSchedule.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(300_000)); // RPC still down, minutes 5 to 10
    // 2 a minute at most (each read is up to 4 requests: qeval's own retries), plus the 5-minute resync; was 12 a minute.
    expect(loadSchedule.mock.calls.length - later).toBeLessThanOrEqual(11);
    expect(loadSchedule.mock.calls.length - later).toBeGreaterThanOrEqual(5);
    // The RPC is back and so is the network: the radio reads at once and plays, not at the next retry (up to 60 s away).
    const now = Math.floor(Date.now() / 1000);
    next = () => ({ ...schedule(), entries: [{ track: 2, title: "", start: now - 10, end: now + 1000, offset: 0, queued: false, by: "", note: "" }] });
    act(() => { window.dispatchEvent(new Event("online")); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(result.current.audio.src).toContain("/2.mp3");
    expect(result.current.audio.paused).toBe(false);
    expect(result.current.error).toBe("");
    // A read that worked reset the backoff: the next failure is retried within 5 s again.
    next = () => { throw new Error("offline"); };
    act(() => { result.current.resync(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    const n = loadSchedule.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(loadSchedule.mock.calls.length).toBe(n + 1);
    act(() => { result.current.toggle(); }); // Stop
    const stopped = loadSchedule.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(loadSchedule.mock.calls.length).toBe(stopped);
  });
  it("Stop during a gap silences its jingle, and the radio stays stopped", async () => {
    const { result, el } = await tuned();
    act(() => { el.end(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    const gap = jingle();
    act(() => { result.current.toggle(); });
    expect(paused.has(gap)).toBe(true);
    expect(result.current.playing).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(6000)); // track 2 airs at T0 + 5
    expect(result.current.audio.paused).toBe(true);
    expect(result.current.playing).toBe(false);
  });
  it("Listen during a gap waits for the next entry, never replays the ended file", async () => {
    const { result, el } = await tuned();
    const a = result.current.audio;
    act(() => { el.end(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    act(() => { result.current.toggle(); }); // Stop
    const play = vi.spyOn(a, "play");
    const plays = play.mock.calls.length;
    act(() => { result.current.toggle(); }); // Listen, still in the gap
    expect(play.mock.calls.length).toBe(plays);
    expect(result.current.playing).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(a.src).toContain("/2.mp3");
    expect(a.paused).toBe(false);
  });
  it("the volume reaches the gap jingle", async () => {
    const { result, el } = await tuned();
    act(() => { el.end(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    act(() => { result.current.setVolume(0.4); });
    expect(jingle().volume).toBe(0.4);
  });
  it("a rejoin the browser refuses (iOS, no gesture) asks for a tap instead of a silent \"on\"", async () => {
    const { result, el } = await tuned();
    const a = result.current.audio;
    act(() => { el.end(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    vi.spyOn(a, "play").mockImplementationOnce(() => Promise.reject(new DOMException("no gesture", "NotAllowedError")));
    await act(() => vi.advanceTimersByTimeAsync(6000)); // track 2 airs at T0 + 5, play() refused
    expect(a.src).toContain("/2.mp3");
    expect(result.current.error).toBe(TAP_TO_RESUME);
    expect(result.current.playing).toBe(false);
    act(() => { result.current.toggle(); }); // the tap
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(a.paused).toBe(false);
    expect(result.current.error).toBe("");
  });
});

describe("usePlayer live, silence", () => {
  // An element whose paused and ended follow play(), pause() and the file's end as a browser's do, events included.
  const real = (a: HTMLAudioElement) => {
    let paused = true;
    let endedSrc = "";
    Object.defineProperty(a, "paused", { get: () => paused, configurable: true });
    Object.defineProperty(a, "ended", { get: () => endedSrc !== "" && a.src === endedSrc, configurable: true });
    vi.spyOn(a, "play").mockImplementation(() => { if (paused) { paused = false; a.dispatchEvent(new Event("play")); } return Promise.resolve(); });
    vi.spyOn(a, "pause").mockImplementation(() => { if (!paused) { paused = true; a.dispatchEvent(new Event("pause")); } });
    return { end: () => { endedSrc = a.src; paused = true; a.dispatchEvent(new Event("pause")); a.dispatchEvent(new Event("ended")); } };
  };
  const tuned = async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: T0 * 1000 });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    resetPlayable();
    const r = renderHook(() => usePlayer(cat));
    await act(() => vi.advanceTimersByTimeAsync(100));
    const el = real(r.result.current.audio);
    act(() => { r.result.current.setVolume(0); }); // no tune-in jingle: here it would still be on
    act(() => { r.result.current.toggle(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(r.result.current.audio.src).toContain("/1.mp3");
    expect(r.result.current.audio.paused).toBe(false);
    return { ...r, el };
  };
  afterEach(() => { resetPlayable(); });

  it("a file that failed twice comes back on its own at the next entry, at its second", async () => {
    const { result } = await tuned();
    const a = result.current.audio;
    act(() => { a.dispatchEvent(new Event("error")); }); // the radio's silent retry
    await act(() => vi.advanceTimersByTimeAsync(10));
    act(() => { a.dispatchEvent(new Event("error")); }); // given up: paused, "not responding"
    expect(a.paused).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(6000)); // track 2 airs at T0 + 5
    expect(a.src).toContain("/2.mp3");
    expect(a.paused).toBe(false);
    expect(result.current.error).toBe("");
    act(() => { a.dispatchEvent(new Event("loadedmetadata")); });
    expect(a.currentTime).toBeLessThan(3); // at the slot's second, not track 1's
  });
  it("a pause the listener chose stays a pause, even if the file then fails", async () => {
    const { result } = await tuned();
    const a = result.current.audio;
    act(() => { a.dispatchEvent(new Event("error")); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    act(() => { result.current.toggle(); }); // the listener pauses
    act(() => { a.dispatchEvent(new Event("error")); });
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(a.paused).toBe(true);
    expect(a.src).toContain("/1.mp3");
  });
  it("a file shorter than its slot: the next entry plays on its own", async () => {
    const { result, el } = await tuned();
    const a = result.current.audio;
    act(() => { el.end(); }); // an ended element is paused, by the browser, not the listener
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(a.src).toContain("/2.mp3");
    expect(a.paused).toBe(false);
  });
  it("a file shorter than its slot by seconds: the station's jingle fills the gap", async () => {
    const { el } = await tuned();
    const sounded: string[] = [];
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) { sounded.push(this.src); return Promise.resolve(); });
    act(() => { el.end(); }); // at about T0: its slot runs to T0 + 5
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(sounded.some((u) => u.includes("/gnoradio-jingles/"))).toBe(true);
  });
});

describe("usePlayer dead tracks", () => {
  it("marks a track dead only when no source ever answered for it", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    resetPlayable();
    const one = { ...cat, byId: new Map([[7, { id: 7, audio: "https://media.example/7.mp3", duration: 300 }], [8, { id: 8, audio: "https://media.example/8.mp3", duration: 300 }]]) } as unknown as Catalog;
    const { result } = renderHook(() => usePlayer(one));
    act(() => { result.current.playList([7], 0); });
    act(() => { result.current.audio.dispatchEvent(new Event("loadedmetadata")); result.current.audio.dispatchEvent(new Event("error")); });
    expect(isDead(one.byId.get(7))).toBe(false); // it answered, then the network dropped
    act(() => { result.current.playList([8], 0); });
    act(() => { result.current.audio.dispatchEvent(new Event("error")); });
    expect(isDead(one.byId.get(8))).toBe(true);
  });
  it("keeps what a source answered when the same file is loaded again", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    resetPlayable();
    const one = { ...cat, byId: new Map([[7, { id: 7, audio: "https://media.example/7.mp3", duration: 300 }]]) } as unknown as Catalog;
    const { result } = renderHook(() => usePlayer(one));
    act(() => { result.current.playList([7], 0); });
    act(() => { result.current.audio.dispatchEvent(new Event("loadedmetadata")); });
    act(() => { result.current.playList([7], 0); }); // same src: no new loadedmetadata
    act(() => { result.current.audio.dispatchEvent(new Event("error")); });
    expect(isDead(one.byId.get(7))).toBe(false);
  });
});

describe("nextSkew", () => {
  it("keeps the max of the recent samples, so the skew can come down", () => {
    let w: number[] = [];
    for (const x of [2, 1.5, 1]) w = nextSkew(w, x);
    expect(Math.max(...w)).toBe(2); // a block's lag: the largest is the closest
    for (let i = 0; i < 6; i++) w = nextSkew(w, 1);
    expect(Math.max(...w)).toBe(1); // the old high sample left the window
  });
  it("restarts on a jump of the local clock", () => {
    expect(nextSkew([120, 121], 1)).toEqual([1]);
  });
});

describe("usePlayer library", () => {
  it("plays a list without its dead tracks, from the first live one", () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    resetPlayable();
    const lib = { ...cat, byId: new Map([1, 2, 3].map((id) => [id, { id, audio: `https://media.example/${String(id)}.mp3`, duration: 300 }])) } as unknown as Catalog;
    markDead(1);
    markDead(3);
    const { result } = renderHook(() => usePlayer(lib));
    act(() => { result.current.playList([1, 2, 3], 0); });
    expect(result.current.current).toBe(2);
    expect(result.current.queue).toEqual([2]);
    markDead(2);
    act(() => { result.current.playList([2], 0); });
    expect(result.current.queue).toEqual([2]); // nothing live: the call plays nothing new
  });
});

describe("usePlayer silence fixes (round 3)", () => {
  const mounted: (() => void)[] = [];
  afterEach(() => { for (const u of mounted.splice(0)) u(); resetPlayable(); });
  /** listening tunes in to station 0 with an element whose paused/play/pause behave (no sound event unless sent). */
  // Track 1 airs until T0 + 60, track 2 after it.
  const long = (): Schedule => { const s = schedule(); return { ...s, entries: s.entries.map((e) => (e.track === 1 ? { ...e, end: T0 + 60 } : { ...e, start: T0 + 60, end: T0 + 1000 })) }; };
  const listening = async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: T0 * 1000 });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    resetPlayable();
    const r = renderHook(() => usePlayer(cat));
    mounted.push(r.unmount);
    await act(() => vi.advanceTimersByTimeAsync(100));
    const a = r.result.current.audio;
    let paused = true;
    Object.defineProperty(a, "paused", { get: () => paused, configurable: true });
    vi.spyOn(a, "play").mockImplementation(() => { if (paused) { paused = false; a.dispatchEvent(new Event("play")); } return Promise.resolve(); });
    vi.spyOn(a, "pause").mockImplementation(() => { if (!paused) { paused = true; a.dispatchEvent(new Event("pause")); } });
    // The load algorithm: setting src pauses the element without a pause event (play() then fires "play" again).
    const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src");
    Object.defineProperty(a, "src", { get: () => d?.get?.call(a) as string, set: (v: string) => { sets.push(v); paused = true; d?.set?.call(a, v); }, configurable: true });
    act(() => { r.result.current.setVolume(0); }); // no tune-in jingle
    act(() => { r.result.current.toggle(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    return { ...r, a };
  };
  const sets: string[] = []; // every src the element was given
  const reloads = (part: string) => sets.filter((v) => v.includes(part)).length;

  it("P2 usePosition returns a stable value although each currentTime read differs (WebKit), and follows timeupdate", () => {
    const a = new Audio();
    let t = 10;
    Object.defineProperty(a, "currentTime", { get: () => (t += 0.001), configurable: true });
    const { result } = renderHook(() => usePosition(a));
    const first = result.current;
    expect(first).toBeGreaterThan(10);
    act(() => { a.dispatchEvent(new Event("timeupdate")); });
    expect(result.current).toBeGreaterThan(first);
  });

  it("P4 a dead file on air is loaded again (src set anew), then the note shows and the next entry plays", async () => {
    const { result, a } = await listening();
    expect(a.src).toContain("/1.mp3");
    sets.length = 0;
    act(() => { a.dispatchEvent(new Event("error")); }); // a 404: no other gateway
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(reloads("/1.mp3")).toBe(1); // the retry really reloads
    act(() => { a.dispatchEvent(new Event("error")); });
    expect(result.current.playing).toBe(true); // the radio is on, waiting for the next entry: Stop, not Listen
    await act(() => vi.advanceTimersByTimeAsync(6000)); // track 2 airs at T0 + 5
    expect(a.src).toContain("/2.mp3");
    expect(a.paused).toBe(false);
    expect(isDead(cat.byId.get(1))).toBe(true);
  });

  it("P4 the note says the track is not responding while the radio waits", async () => {
    next = long;
    const { result, a } = await listening();
    act(() => { a.dispatchEvent(new Event("error")); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    act(() => { a.dispatchEvent(new Event("error")); });
    await act(() => vi.advanceTimersByTimeAsync(6100));
    expect(result.current.error).toBe(NOT_RESPONDING);
    expect(result.current.playing).toBe(true);
  });

  it("P3 a stalled file is reloaded at the chain's second, again after a backoff while its entry airs; nothing is marked dead", async () => {
    next = long;
    const { result, a } = await listening();
    Object.defineProperty(a, "readyState", { value: HTMLMediaElement.HAVE_METADATA, configurable: true }); // it answered, then stalled
    sets.length = 0;
    const reads = loadSchedule.mock.calls.length;
    act(() => { a.dispatchEvent(new Event("playing")); a.dispatchEvent(new Event("waiting")); });
    await act(() => vi.advanceTimersByTimeAsync(8100)); // no sound, no data
    expect(loadSchedule.mock.calls.length).toBe(reads + 1);
    expect(reloads("/1.mp3")).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(8100 + 2000)); // still stalled: tuned again 2 s later (RELOAD_S)
    expect(reloads("/1.mp3")).toBe(2);
    expect(result.current.playing).toBe(true);
    expect(isDead(cat.byId.get(1))).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(a.src).toContain("/2.mp3");
  });

  it("P3 data still arriving is slow, not stalled", async () => {
    next = long;
    const { a } = await listening();
    const reads = loadSchedule.mock.calls.length;
    for (let i = 0; i < 4; i++) {
      await act(() => vi.advanceTimersByTimeAsync(3000));
      act(() => { a.dispatchEvent(new Event("progress")); });
    }
    expect(loadSchedule.mock.calls.length).toBe(reads);
  });

  it("P3 a stall in an album or playlist buffers on: no skip to the next track", async () => {
    const { result, a } = await listening();
    act(() => { result.current.playList([1, 2], 0); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    Object.defineProperty(a, "readyState", { value: HTMLMediaElement.HAVE_METADATA, configurable: true });
    act(() => { a.dispatchEvent(new Event("playing")); a.dispatchEvent(new Event("waiting")); });
    await act(() => vi.advanceTimersByTimeAsync(8100)); // no sound, no data for a whole STALL_MS
    expect(result.current.current).toBe(1);
    expect(a.src).toContain("/1.mp3");
  });

  it("P5 offline at a track change: the failed read is retried, and coming back online resyncs at once", async () => {
    next = () => { const s = schedule(); return { ...s, entries: s.entries.map((e) => (e.track === 2 ? { ...e, end: T0 + 1000 } : e)) }; };
    const { result, a } = await listening();
    act(() => { a.dispatchEvent(new Event("playing")); });
    loadSchedule.mockImplementationOnce(() => Promise.reject(new Error("Failed to fetch")));
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event("offline")); });
    expect(result.current.error).toBe(OFFLINE);
    await act(() => vi.advanceTimersByTimeAsync(5000)); // the end timer at T0 + 5 fails
    expect(a.src).toContain("/1.mp3");
    expect(result.current.error).toBe(OFFLINE);
    online.mockReturnValue(true);
    await act(() => vi.advanceTimersByTimeAsync(5100)); // retried, not left to the 5-minute resync
    expect(a.src).toContain("/2.mp3");
    expect(result.current.error).toBe("");
    const reads = loadSchedule.mock.calls.length;
    act(() => { window.dispatchEvent(new Event("online")); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(loadSchedule.mock.calls.length).toBeGreaterThan(reads);
    online.mockRestore();
  });

  it("P6 a file behind the chain is moved to its second once it plays, and not again within 20 s", async () => {
    next = long;
    const { a } = await listening();
    act(() => { a.dispatchEvent(new Event("playing")); });
    Object.defineProperty(a, "duration", { value: 300, configurable: true });
    const onAir = () => Date.now() / 1000 - (T0 - 100); // the entry started 100 s before T0
    // The chain clock trails Date.now() by up to 1 s here (the schedule's now is whole seconds).
    const near = onAir() + 0.3; // within ALIGN_S whatever that lag: left alone
    a.currentTime = near;
    act(() => { a.dispatchEvent(new Event("timeupdate")); });
    expect(a.currentTime).toBe(near);
    a.currentTime = onAir() - 10; // 10 s behind (the buffering after the load's seek)
    act(() => { a.dispatchEvent(new Event("timeupdate")); });
    expect(Math.abs(a.currentTime - onAir())).toBeLessThan(1.5);
    a.currentTime = onAir() - 5;
    act(() => { a.dispatchEvent(new Event("timeupdate")); });
    expect(a.currentTime).toBeCloseTo(onAir() - 5, 1); // rate-limited: no stutter loop
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    a.currentTime = onAir() - 5;
    act(() => { a.dispatchEvent(new Event("timeupdate")); });
    expect(Math.abs(a.currentTime - onAir())).toBeLessThan(1.5); // corrected again, 20 s later
  });

  it("P7 a play cut short by a newer load keeps the loading state (buffering), not a silent idle", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: T0 * 1000 });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    const abort = Object.assign(new Error("interrupted by a new load request"), { name: "AbortError" });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementationOnce(() => Promise.reject(abort)).mockImplementation(() => new Promise(() => undefined));
    const { result } = renderHook(() => usePlayer(cat));
    mounted.push(() => undefined);
    act(() => { result.current.playList([1, 2], 0); });
    act(() => { result.current.playList([2], 0); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(result.current.buffering).toBe(true);
  });
});

describe("usePlayer clock samples after a join", () => {
  it("settles the chain's second from a few block times, then re-aligns the file once (3 requests a join)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: T0 * 1000 });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    // The schedule read at the join lags 4 s (its block was old); later blocks lag 1, 3 and 0.5 s.
    next = () => { const s = schedule(); return { ...s, now: Math.floor(Date.now() / 1000) - 4, entries: s.entries.map((e) => (e.track === 1 ? { ...e, end: T0 + 120 } : { ...e, start: T0 + 120, end: T0 + 1000 })) }; };
    const lags = [1, 3, 0.5];
    blockTime.mockClear();
    blockTime.mockImplementation(() => Promise.resolve(Date.now() / 1000 - (lags.shift() ?? 2)));
    const { result, unmount } = renderHook(() => usePlayer(cat));
    await act(() => vi.advanceTimersByTimeAsync(100));
    const a = result.current.audio;
    Object.defineProperty(a, "paused", { get: () => false, configurable: true });
    Object.defineProperty(a, "duration", { value: 300, configurable: true });
    act(() => { result.current.goLive(0); });
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { a.dispatchEvent(new Event("playing")); });
    const at = () => result.current.chainNow() - (T0 - 100); // the file's place on the chain clock
    a.currentTime = at();
    act(() => { a.dispatchEvent(new Event("timeupdate")); }); // in line with the first estimate: not moved
    expect(a.currentTime).toBeCloseTo(at(), 1);
    const old = result.current.chainNow() - Date.now() / 1000;
    expect(old).toBeLessThan(-3.9);
    await act(() => vi.advanceTimersByTimeAsync(13_000)); // the three samples
    expect(result.current.chainNow() - Date.now() / 1000).toBeCloseTo(-0.5, 1); // the closest sample wins
    a.currentTime = Date.now() / 1000 + old - (T0 - 100); // still playing on the old estimate: 3.5 s late
    act(() => { a.dispatchEvent(new Event("timeupdate")); });
    expect(Math.abs(a.currentTime - at())).toBeLessThan(0.1); // re-aligned at once
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(blockTime).toHaveBeenCalledTimes(3);
    unmount();
  });
});

describe("usePlayer round 4", () => {
  const mounted: (() => void)[] = [];
  afterEach(() => { for (const u of mounted.splice(0)) u(); resetPlayable(); });
  const long = (): Schedule => { const s = schedule(); return { ...s, entries: s.entries.map((e) => (e.track === 1 ? { ...e, end: T0 + 60 } : { ...e, start: T0 + 60, end: T0 + 1000 })) }; };
  const sets: string[] = [];
  /** listening tunes in to station 0 at full volume, with an element whose paused, ended and src behave like a browser's. */
  const listening = async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: T0 * 1000 });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    resetPlayable();
    const r = renderHook(() => usePlayer(cat));
    mounted.push(r.unmount);
    await act(() => vi.advanceTimersByTimeAsync(100));
    const a = r.result.current.audio;
    let paused = true;
    let endedSrc = "";
    Object.defineProperty(a, "paused", { get: () => paused, configurable: true });
    Object.defineProperty(a, "ended", { get: () => endedSrc !== "" && a.src === endedSrc, configurable: true });
    vi.spyOn(a, "play").mockImplementation(() => { if (paused) { paused = false; a.dispatchEvent(new Event("play")); } return Promise.resolve(); });
    vi.spyOn(a, "pause").mockImplementation(() => { if (!paused) { paused = true; a.dispatchEvent(new Event("pause")); } });
    const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src");
    Object.defineProperty(a, "src", { get: () => d?.get?.call(a) as string, set: (v: string) => { sets.push(v); paused = true; d?.set?.call(a, v); }, configurable: true });
    act(() => { r.result.current.setVolume(0); }); // no tune-in jingle
    act(() => { r.result.current.toggle(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    act(() => { r.result.current.setVolume(1); });
    act(() => { a.dispatchEvent(new Event("playing")); });
    const end = () => { endedSrc = a.src; paused = true; a.dispatchEvent(new Event("pause")); a.dispatchEvent(new Event("ended")); };
    return { ...r, a, end };
  };

  it.each(["stalled", "waiting"])("a stream whose clock keeps running is never reloaded on %s (WebKit fires it while it plays)", async (ev) => {
    next = long;
    const { a } = await listening();
    Object.defineProperty(a, "readyState", { value: HTMLMediaElement.HAVE_METADATA, configurable: true });
    sets.length = 0;
    const reads = loadSchedule.mock.calls.length;
    act(() => { a.dispatchEvent(new Event(ev)); });
    for (let i = 0; i < 30; i++) {
      a.currentTime += 1; // sound from the buffer, no progress, no playing event
      await act(() => vi.advanceTimersByTimeAsync(1000));
    }
    expect(sets.length).toBe(0);
    expect(loadSchedule.mock.calls.length).toBe(reads);
    // The buffer runs out for good (waiting, the clock stopped): a stall, handled as before (a reload at the chain's second).
    act(() => { a.dispatchEvent(new Event("waiting")); });
    await act(() => vi.advanceTimersByTimeAsync(16_100)); // two STALL_MS at most: the clock may have moved just before a check
    expect(sets.filter((v) => v.includes("/1.mp3")).length).toBe(1);
  });

  it("the next entry gets its own silent retry, even after the one before used its own (no silence for a whole track)", async () => {
    const { a } = await listening();
    act(() => { a.dispatchEvent(new Event("error")); }); // track 1 drops: reloaded once, silently
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(a.src).toContain("/1.mp3");
    await act(() => vi.advanceTimersByTimeAsync(6000)); // track 2 airs at T0 + 5
    expect(a.src).toContain("/2.mp3");
    sets.length = 0;
    act(() => { a.dispatchEvent(new Event("error")); }); // a slow host's first byte: track 2's own retry
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(sets.filter((v) => v.includes("/2.mp3")).length).toBe(1);
    expect(a.paused).toBe(false);
    expect(isDead(cat.byId.get(2))).toBe(false);
  });

  it("Stop during a track change's fade-out stays stopped: the change neither loads nor plays, the volume is the listener's", async () => {
    const { result, a } = await listening();
    Object.defineProperty(a, "duration", { value: 300, configurable: true });
    a.currentTime = 200; // far from its end: the end timer's sync fades it out
    const reads = loadSchedule.mock.calls.length;
    while (loadSchedule.mock.calls.length === reads) await act(() => vi.advanceTimersByTimeAsync(50));
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(a.volume).toBeLessThan(1); // fading out
    act(() => { result.current.toggle(); }); // Stop
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(a.src).toContain("/1.mp3");
    expect(a.paused).toBe(true);
    expect(result.current.playing).toBe(false);
    expect(a.volume).toBe(1);
  });

  it("Listen pressed while a failed file is being reloaded tunes in, it is not taken for Stop (the element is not paused after an error)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: T0 * 1000 });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    resetPlayable();
    const r = renderHook(() => usePlayer(cat));
    mounted.push(r.unmount);
    await act(() => vi.advanceTimersByTimeAsync(100));
    const a = r.result.current.audio;
    // A browser's element: a source error leaves it unpaused, with an error, until the next load; the play() it was given rejects.
    let paused = true;
    let error: MediaError | null = null;
    Object.defineProperty(a, "paused", { get: () => paused, configurable: true });
    Object.defineProperty(a, "error", { get: () => error, configurable: true });
    vi.spyOn(a, "play").mockImplementation(() => { if (paused) { paused = false; a.dispatchEvent(new Event("play")); } return Promise.reject(Object.assign(new Error("404"), { name: "NotSupportedError" })); });
    vi.spyOn(a, "pause").mockImplementation(() => { if (!paused) { paused = true; a.dispatchEvent(new Event("pause")); } });
    const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src");
    Object.defineProperty(a, "src", { get: () => d?.get?.call(a) as string, set: (v: string) => { paused = true; error = null; d?.set?.call(a, v); }, configurable: true });
    act(() => { r.result.current.setVolume(0); }); // no tune-in jingle
    act(() => { r.result.current.toggle(); }); // a /live/N link tuned in on arrival
    await act(() => vi.advanceTimersByTimeAsync(10));
    let release: () => void = () => undefined;
    loadSchedule.mockImplementationOnce(() => new Promise((ok) => { release = () => { ok(next()); }; }));
    error = { code: 4 } as MediaError;
    act(() => { a.dispatchEvent(new Event("error")); }); // a 404: reloaded at the chain's second, the read still on its way
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(r.result.current.playing).toBe(false); // the button says Listen
    act(() => { r.result.current.toggle(); }); // the listener presses it
    release();
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(a.src).toContain("/1.mp3");
    expect(a.paused).toBe(false);
  });

  it("a track change whose fade-out is overtaken by a newer sync does not leave the station mute", async () => {
    const { result, a, end } = await listening();
    expect(a.volume).toBe(1);
    Object.defineProperty(a, "duration", { value: 300, configurable: true });
    a.currentTime = 298; // the old file has 2 s left: the end timer's sync fades it out
    const reads = loadSchedule.mock.calls.length;
    while (loadSchedule.mock.calls.length === reads) await act(() => vi.advanceTimersByTimeAsync(50));
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(a.volume).toBeLessThan(1); // fading out
    act(() => { end(); }); // the old file ends mid-fade: onEnd's sync loads the next track without a fade
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(a.src).toContain("/2.mp3");
    expect(a.paused).toBe(false);
    expect(result.current.playing).toBe(true);
    expect(a.volume).toBe(1);
  });
});

describe("usePlayer round 5", () => {
  const mounted: (() => void)[] = [];
  afterEach(() => { for (const u of mounted.splice(0)) u(); resetPlayable(); metaUp = true; stream = ""; loadSchedule.mockReset(); loadSchedule.mockImplementation(() => Promise.resolve(next())); });
  const sets: { el: HTMLMediaElement; v: string }[] = []; // every src any element was given
  // A player listening to the radio, its element's paused following play() and pause() as a browser's does.
  const listening = async (c: Catalog = cat) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: T0 * 1000 });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src");
    sets.length = 0;
    vi.spyOn(HTMLMediaElement.prototype, "src", "set").mockImplementation(function (this: HTMLMediaElement, v: string) { sets.push({ el: this, v }); d?.set?.call(this, v); });
    resetPlayable();
    const r = renderHook(() => usePlayer(c));
    mounted.push(r.unmount);
    await act(() => vi.advanceTimersByTimeAsync(100));
    const a = r.result.current.audio;
    let paused = true;
    let ended = false;
    Object.defineProperty(a, "paused", { get: () => paused, configurable: true });
    Object.defineProperty(a, "ended", { get: () => ended, configurable: true });
    vi.spyOn(a, "play").mockImplementation(() => { if (paused) { paused = false; ended = false; a.dispatchEvent(new Event("play")); } return Promise.resolve(); });
    vi.spyOn(a, "pause").mockImplementation(() => { if (!paused) { paused = true; a.dispatchEvent(new Event("pause")); } });
    act(() => { r.result.current.setVolume(0); }); // no tune-in jingle
    act(() => { r.result.current.toggle(); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    const end = () => { ended = true; paused = true; a.dispatchEvent(new Event("pause")); a.dispatchEvent(new Event("ended")); };
    return { ...r, a, end };
  };

  it("B5 tuning to a station whose Jamendo track has no stream (meta failing) stops the old station's file", async () => {
    const two = {
      ...cat,
      byId: new Map([...cat.byId, [9, { id: 9, audio: "jamendo:9", duration: 300 }]] as never),
      stations: [...cat.stations, { id: 1, name: "Latin", now: { track: 9, offset: 10 } }],
    } as unknown as Catalog;
    const { result, a } = await listening(two);
    expect(a.src).toContain("/1.mp3");
    expect(a.paused).toBe(false);
    metaUp = false;
    stream = "";
    next = () => ({ ...schedule(), entries: [{ track: 9, title: "", start: T0 - 10, end: T0 + 300, offset: 0, queued: false, by: "", note: "" }] });
    act(() => { result.current.goLive(1); });
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(result.current.error).toBe("This track has no playable source.");
    expect(a.paused).toBe(true); // was false: Main's track 1 played on under Latin's name
  });

  it("B6 a file ending in the next entry's warm-up window does not fetch that file a second time", async () => {
    const { end } = await listening(); // track 2 airs at T0 + 5: warmed at once
    const warm = () => sets.filter((x) => x.v.includes("/2.mp3")).length;
    expect(warm()).toBe(1);
    act(() => { end(); }); // track 1 ends before its slot: a sync, which arms the warm-up again
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(warm()).toBe(1); // was 2: two downloads of one file, Chromium's cache made the second wait 15 s
  });

  it("B7 at the end of an entry, the next one the schedule already read loads before the read answers", async () => {
    const { a } = await listening();
    loadSchedule.mockImplementation(() => new Promise(() => undefined)); // the RPC is slow from here
    await act(() => vi.advanceTimersByTimeAsync(5000)); // T0 + 5: track 2's second
    expect(a.src).toContain("/2.mp3"); // was /1.mp3 until the read answered
    expect(a.paused).toBe(false);
  });

  it("B8 a stream that answered then dropped is reloaded at the chain's second with a backoff, not once only", async () => {
    next = () => { const s = schedule(); return { ...s, entries: s.entries.map((e) => (e.track === 1 ? { ...e, end: T0 + 60 } : { ...e, start: T0 + 60, end: T0 + 1000 })) }; };
    const { result, a } = await listening();
    act(() => { a.dispatchEvent(new Event("loadedmetadata")); a.dispatchEvent(new Event("playing")); }); // it answered, sound
    const loads = () => sets.filter((x) => x.el === a && x.v.includes("/1.mp3")).length;
    const before = loads();
    act(() => { a.dispatchEvent(new Event("error")); }); // the host drops
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(loads()).toBe(before + 1);
    act(() => { a.dispatchEvent(new Event("error")); }); // still down
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(loads()).toBe(before + 2); // was before + 1: the rest of the track silent
    expect(a.currentTime).toBeGreaterThan(100); // at the chain's second
    expect(isDead(cat.byId.get(1))).toBe(false);
    expect(result.current.playing).toBe(true);
  });

  it("B8 a Jamendo stream that drops after answering is reloaded with a fresh signed URL (its meta asked again)", async () => {
    next = () => { const s = schedule(); return { ...s, entries: s.entries.map((e) => (e.track === 1 ? { ...e, end: T0 + 60 } : { ...e, start: T0 + 60, end: T0 + 1000 })) }; };
    stream = "https://prod-1.storage.jamendo.com/?trackid=9";
    const jam = { ...cat, byId: new Map([[1, { id: 1, audio: "jamendo:9", duration: 300 }], [2, cat.byId.get(2)]] as never) } as unknown as Catalog;
    const { result, a } = await listening(jam);
    act(() => { a.dispatchEvent(new Event("loadedmetadata")); a.dispatchEvent(new Event("playing")); });
    const loads = () => sets.filter((x) => x.el === a && x.v.includes("jamendo.com")).length;
    const before = loads();
    dropped = 0;
    act(() => { a.dispatchEvent(new Event("error")); });
    await act(() => vi.advanceTimersByTimeAsync(10));
    act(() => { a.dispatchEvent(new Event("error")); a.dispatchEvent(new Event("pause")); }); // Chromium pauses on a network error
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(loads()).toBe(before + 2);
    expect(dropped).toBeGreaterThan(0);
    expect(result.current.playing).toBe(true); // on: Stop, not Listen
    act(() => { result.current.toggle(); }); // Stop ends the wait
    act(() => { a.dispatchEvent(new Event("error")); });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(loads()).toBe(before + 2);
  });

  it("B8 a file that stalled, then errors on its reload (Chromium gives up a hung request), is reloaded again", async () => {
    next = () => { const s = schedule(); return { ...s, entries: s.entries.map((e) => (e.track === 1 ? { ...e, end: T0 + 120 } : { ...e, start: T0 + 120, end: T0 + 1000 })) }; };
    const { result, a } = await listening();
    const loads = () => sets.filter((x) => x.el === a && x.v.includes("/1.mp3")).length;
    const before = loads();
    await act(() => vi.advanceTimersByTimeAsync(20_100)); // no first byte: a stall, reloaded
    expect(loads()).toBe(before + 1);
    act(() => { a.dispatchEvent(new Event("error")); a.dispatchEvent(new Event("pause")); });
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(loads()).toBe(before + 2); // was before + 1: silent until the next entry
    expect(result.current.playing).toBe(true);
  });

  it("B8 with the RPC down, the schedule already read plays on: the next entry at its second", async () => {
    const { a, end } = await listening();
    next = () => { throw new Error("Failed to fetch"); };
    act(() => { end(); }); // track 1 ends at T0 + 0.1, the read fails, and every one after it
    await act(() => vi.advanceTimersByTimeAsync(5500)); // track 2 airs at T0 + 5
    expect(a.src).toContain("/2.mp3"); // was /1.mp3: silent until the RPC came back
    expect(a.paused).toBe(false);
  });
});
