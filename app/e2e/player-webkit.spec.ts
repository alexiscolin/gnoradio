import type { Page } from "@playwright/test";
import { expect, nav, open, player, rpc, test } from "./fixtures";
import { TRACK_MUSIC, jamendoMeta, music, slots, listen } from "./player-helpers";

// P2: WebKit reads a new currentTime at every call while playing; the position must not loop React
// (error #185, a blank page). Every track is served as MP3 silence here: MPEG-1 Layer III frames whose
// side info is all zero decode to silence (32 kbps, 44.1 kHz, mono: 104 bytes per 26 ms frame).
const FRAME = Buffer.concat([Buffer.from([0xff, 0xfb, 0x10, 0xc0]), Buffer.alloc(100)]);
const MP3 = Buffer.concat(Array.from({ length: Math.ceil(900 / 0.026) }, () => FRAME)); // 15 minutes

async function serveMp3(page: Page) {
  await page.route((u) => u.origin !== "http://127.0.0.1:5173", async (route) => {
    // WebKit reports audio requests as "other": tell them by their URL.
    const audio = route.request().resourceType() === "media" || /\.(mp3|ogg|wav)(\?|$)|storage\.jamendo\.com|\/stream\?/.test(route.request().url());
    if (!audio) return route.fallback();
    const m = /bytes=(\d+)-(\d*)/.exec(route.request().headers()["range"] ?? "");
    const from = m ? Number(m[1]) : 0;
    const to = m?.[2] ? Math.min(Number(m[2]), MP3.length - 1) : MP3.length - 1;
    await route.fulfill({
      status: m ? 206 : 200,
      headers: { "content-type": "audio/mpeg", "accept-ranges": "bytes", "access-control-allow-origin": "*", ...(m ? { "content-range": `bytes ${String(from)}-${String(to)}/${String(MP3.length)}` } : {}) },
      body: MP3.subarray(from, to + 1),
    });
  });
}

/** plays checks the music moves for a few seconds while the app stays on screen (no React loop). */
async function plays(page: Page) {
  await expect.poll(async () => (await music(page))?.t ?? 0, { timeout: 20_000 }).toBeGreaterThan(1);
  const a = (await music(page))?.t ?? 0;
  await page.waitForTimeout(3000);
  expect((await music(page))?.t ?? 0).toBeGreaterThan(a + 1.5);
  await expect(nav(page)).toBeVisible();
}

test("WebKit: the radio plays and the page stays up", async ({ page }) => {
  const slot = (await slots()).find((s) => s.left > 30 && !s.audio.startsWith("ipfs"));
  test.skip(!slot, "no station with 30 s left on air");
  if (!slot) return;
  await page.addInitScript(TRACK_MUSIC);
  await jamendoMeta(page, [slot.audio, slot.next.audio]);
  await serveMp3(page);
  await open(page, `/live/${String(slot.station)}`);
  const p = await player(page, false);
  await listen(p);
  await plays(page);
  await expect(p.getByRole("button", { name: "Stop listening" })).toBeVisible();
});

test("WebKit: a library track plays and the page stays up", async ({ page }) => {
  const track = await rpc.track(1);
  await page.addInitScript(TRACK_MUSIC);
  await serveMp3(page);
  await open(page, "/library");
  await page.getByRole("textbox", { name: /Search tracks, artists/ }).fill(`${track.title} ${track.artistName}`);
  await page.getByRole("main").getByRole("button", { name: new RegExp(`${track.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }).first().click();
  const p = await player(page, false);
  await expect(p.getByRole("button", { name: "Pause" })).toBeVisible();
  await plays(page);
});
