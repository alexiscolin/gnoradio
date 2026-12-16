import { expect, open, player, test } from "./fixtures";
import { TRACK_MUSIC, jamendoMeta, slots, sounding, streamOf, listen } from "./player-helpers";

const urlOf = (audio: string) => (audio.startsWith("jamendo:") ? streamOf(audio) : audio.startsWith("audius:") ? `/tracks/${audio.slice(7)}/stream` : audio);

// P4: the file on air answers 404. The radio says so, stays on (its button stops it), and the next entry plays.
// A live-chain smoke test: it needs a station changing track soon, and reports itself skipped (with why) when none does.
test("live-chain smoke: a dead file on air: the note shows, the radio stays on, the next entry plays", async ({ page, mobile }) => {
  test.setTimeout(150_000);
  let slot;
  for (let i = 0; i < 6 && !slot; i++) {
    slot = (await slots()).find((s) => s.left > 20 && s.left < 75 && !s.audio.startsWith("ipfs") && !s.next.audio.startsWith("ipfs"));
    if (!slot) await page.waitForTimeout(10_000);
  }
  test.skip(!slot, "SKIPPED, not passed: no station changes track within 20-75 s right now (live chain)");
  if (!slot) return;
  const dead = urlOf(slot.audio);
  await page.addInitScript(TRACK_MUSIC);
  await jamendoMeta(page, [slot.audio, slot.next.audio]);
  await page.route((u) => u.href.includes(dead), (route) => route.fulfill({ status: 404, body: "", headers: { "access-control-allow-origin": "*" } }));
  await open(page, `/live/${String(slot.station)}`);
  const p = await player(page, mobile);
  await expect(p.getByRole("button", { name: slot.name, exact: true })).toBeVisible();
  // The /live link tunes in on arrival: click Listen only if it did not, or the click may land as the button turns to Stop.
  const on = p.getByRole("button", { name: "Stop listening" }).or(p.getByRole("alert")).first();
  if (!(await on.waitFor({ timeout: 5000 }).then(() => true, () => false))) await listen(p);
  await expect(p.getByRole("alert")).toContainText("This track isn't responding.", { timeout: 15_000 });
  await expect(p.getByRole("button", { name: "Stop listening" })).toBeVisible(); // on, waiting for the next entry
  expect(await sounding(page, urlOf(slot.next.audio), (slot.left + 20) * 1000), "the next entry plays").toBe(true);
  await expect(p.getByRole("alert")).toHaveCount(0);
});
