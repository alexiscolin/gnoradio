import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Player } from "./usePlayer";
import { useMediaMeta } from "./useMediaMeta";

const handlers = new Map<string, (() => void) | null>();
vi.stubGlobal("MediaMetadata", class { title = ""; });
Object.defineProperty(navigator, "mediaSession", {
  configurable: true,
  value: { metadata: null, playbackState: "none", setActionHandler: (a: string, h: (() => void) | null) => { handlers.set(a, h); } },
});
afterEach(() => { handlers.clear(); });

// Between two entries (rejoin) the element is paused, yet the radio is on: playing.
const gap = () => ({ audio: { paused: true, pause: vi.fn() }, mode: "live", station: 0, current: 1, playing: true, toggle: vi.fn(), next: vi.fn(), prev: vi.fn(), goLive: vi.fn() }) as unknown as Player;

describe("useMediaMeta keys", () => {
  it("the pause key stops the radio between two entries", () => {
    const p = gap();
    renderHook(() => { useMediaMeta(null, { k: "listen" }, p); });
    handlers.get("pause")?.();
    expect(p.toggle).toHaveBeenCalledTimes(1);
    expect(navigator.mediaSession.playbackState).toBe("playing");
  });
  it("the play key leaves a radio that is on alone", () => {
    const p = gap();
    renderHook(() => { useMediaMeta(null, { k: "listen" }, p); });
    handlers.get("play")?.();
    expect(p.toggle).not.toHaveBeenCalled();
  });
});
