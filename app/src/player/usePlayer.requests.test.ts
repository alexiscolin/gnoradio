import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Catalog } from "../lib/types";
import { usePlayer } from "./usePlayer";

// The RPC is down: every request the radio makes fails at once (lib/gno's own retries included), counted at fetch.
const cat = {
  byId: new Map([[1, { id: 1, audio: "https://media.example/1.mp3", duration: 300 }]]),
  tracks: [], stations: [{ id: 0, name: "Main", now: { track: 1, offset: 0 } }], genres: [],
} as unknown as Catalog;

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("usePlayer with the RPC down", () => {
  it("a listener's requests back off to a few a minute (was about 30)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const fetch = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) { this.dispatchEvent(new Event("play")); return Promise.resolve(); });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    const { result, unmount } = renderHook(() => usePlayer(cat));
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { result.current.setVolume(0); }); // no tune-in jingle
    act(() => { result.current.toggle(); }); // Listen: the catalog's track plays, the schedule read fails
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    const at5 = fetch.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    const perMinute = (fetch.mock.calls.length - at5) / 5;
    expect(perMinute).toBeLessThanOrEqual(9); // each read is up to 4 requests (lib/gno retries), 30 to 60 s apart
    expect(perMinute).toBeGreaterThanOrEqual(3); // still trying
    unmount();
  });
});
