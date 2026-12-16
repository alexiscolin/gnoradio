import { expect, open, player, test } from "./fixtures";
import { TRACK_MUSIC, jamendoMeta, slots, sounding, streamOf, listen } from "./player-helpers";

// P1: a Jamendo track on air, its stream still on its way (/api/meta 3 s slow): the player's two loads (the
// click, then the schedule sync) must both wait for the one request, and the station must sound.
test("a Jamendo track on air sounds with /api/meta 3 s slow, from one request per bucket", async ({ page, mobile }) => {
  test.setTimeout(90_000);
  const slot = (await slots()).find((s) => s.audio.startsWith("jamendo:") && s.left > 40);
  test.skip(!slot, "no station plays a Jamendo pointer with 40 s left right now");
  if (!slot) return;
  await page.addInitScript(TRACK_MUSIC);
  const asked = await jamendoMeta(page, [slot.audio, slot.next.audio], 3000);
  await open(page, `/live/${String(slot.station)}`);
  const p = await player(page, mobile);
  await expect(p.getByRole("button", { name: slot.name, exact: true })).toBeVisible();
  // The "no source" note, even for a moment, is the race: the stream was only on its way.
  await page.evaluate(() => {
    const w = window as unknown as { __noSource: boolean };
    w.__noSource = false;
    new MutationObserver(() => { w.__noSource ||= document.body.textContent.includes("This track has no playable source."); })
      .observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  const t0 = Date.now();
  await listen(p);
  expect(await sounding(page, streamOf(slot.audio), 10_000), "sound within 10 s").toBe(true);
  console.log(`first sound ${String(Date.now() - t0)} ms after Listen (meta 3 s slow)`);
  expect(await page.evaluate(() => (window as unknown as { __noSource: boolean }).__noSource), "never \"no playable source\"").toBe(false);
  for (const [bucket, n] of asked) expect(n, `requests for ${bucket}`).toBe(1); // cached: never one per play
});
