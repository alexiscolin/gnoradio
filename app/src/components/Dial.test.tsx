import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useGlide } from "./Dial";

// jsdom has no matchMedia: motion allowed.
vi.stubGlobal("matchMedia", () => ({ matches: false }));
afterEach(() => { vi.restoreAllMocks(); });

/** frames counts the animation frames the ring asks for while playback reports its time 4 times. */
function frames(hidden: boolean, onScreen: boolean): number {
  vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
  const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
  const seen = { current: onScreen };
  const { rerender, result } = renderHook(({ f }) => useGlide(f, seen), { initialProps: { f: 0.1 } });
  for (const f of [0.105, 0.11, 0.115, 0.12]) rerender({ f });
  if (hidden || !onScreen) expect(result.current[0]).toBe(0.12); // unseen, it is still right where the track is
  return raf.mock.calls.length;
}

describe("useGlide", () => {
  it("animates between two time reports when someone can see it", () => {
    expect(frames(false, true)).toBeGreaterThan(0);
  });
  it("draws no frame in a background tab or off screen (the phone's closed sheet): it jumps", () => {
    expect(frames(true, true)).toBe(0);
    expect(frames(false, false)).toBe(0);
  });
});
