import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { rpc } from "./fixtures";

// Shared by the player-*.spec.ts files: which station has what on air, the music element's state,
// and an /api/meta stand-in that hands out Jamendo stream URLs (the media route then serves them).

/** On air on a station now: the entry, its track's audio and the entry after it. */
export interface Slot { station: number; name: string; track: number; audio: string; left: number; next: { track: number; audio: string } }

/** slots lists what every genre station plays now (left: seconds to the end of the entry), read from the devnet. */
export async function slots(): Promise<Slot[]> {
  const out: Slot[] = [];
  for (const st of (await rpc.stations()).filter((s) => s.tracks > 0)) {
    const s = await rpc.schedule(st.id, 900);
    const i = s.entries.findIndex((e) => e.start <= s.now && s.now < e.end);
    const e = s.entries[i];
    const n = s.entries[i + 1];
    if (!e || n?.start !== e.end || n.track === e.track) continue;
    out.push({ station: st.id, name: st.name, track: e.track, audio: (await rpc.track(e.track)).audio, left: e.end - s.now, next: { track: n.track, audio: (await rpc.track(n.track)).audio } });
  }
  return out;
}

/** streamOf is the Jamendo stream URL the meta stand-in gives a pointer (served as audio by the offline route). */
export const streamOf = (audio: string) => `https://prod-1.storage.jamendo.com/?trackid=${audio.slice(8)}&format=mp31`;

/**
 * jamendoMeta answers /api/meta?bucket=N after delayMs with a stream for each of these Jamendo pointers,
 * and counts the requests per URL.
 */
export async function jamendoMeta(page: Page, pointers: readonly string[], delayMs = 0): Promise<Map<string, number>> {
  const asked = new Map<string, number>();
  const body = JSON.stringify(Object.fromEntries(pointers.filter((a) => a.startsWith("jamendo:")).map((a) => [a, {
    title: `Track ${a}`, artist: "Someone", artistId: "1", artwork: "", permalink: "", streamable: true, stream: streamOf(a),
  }])));
  await page.route("**/api/meta?bucket=*", async (route: Route) => {
    const u = new URL(route.request().url());
    asked.set(u.search, (asked.get(u.search) ?? 0) + 1);
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    await route.fulfill({ status: 200, contentType: "application/json", body }).catch(() => undefined); // the page may be gone
  });
  return asked;
}

/** Keeps every element the page played (jingles aside) in window.__played: the player's own element first. */
export const TRACK_MUSIC = `(() => {
  const played = []; window.__played = played;
  const op = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (!played.includes(this) && !/gnoradio-jingles/.test(this.src)) played.push(this);
    return op.apply(this, arguments);
  };
})();`;

/** music reads the player's element: its source, position and state (null before the first play). */
export const music = (page: Page) => page.evaluate(() => {
  const a = (window as unknown as { __played?: HTMLMediaElement[] }).__played?.[0];
  return a ? { src: a.src, t: a.currentTime, paused: a.paused, err: a.error?.code ?? 0 } : null;
});

/** sounding resolves once the music's position moved by more than 0.5 s on src matching part, within ms. */
export async function sounding(page: Page, part: string, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  let first: number | undefined;
  while (Date.now() < end) {
    const m = await music(page);
    if (m && m.src.includes(part) && !m.paused) {
      first ??= m.t;
      if (m.t - first > 0.5) return true;
    } else first = undefined;
    await page.waitForTimeout(250);
  }
  return false;
}

/** listen presses Listen unless the radio is on already: a /live/N link tunes in on arrival, and a headless
 * browser lets that start without a gesture. */
export async function listen(p: Locator) {
  const button = p.getByRole("button", { name: /^(Listen live|Stop listening)/ }); // "(loading)" while no sound yet
  await expect(button).toBeVisible();
  if ((await button.getAttribute("aria-label")) === "Listen live") await button.click();
}
