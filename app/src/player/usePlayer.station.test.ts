import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Catalog } from "../lib/types";
import { usePlayer } from "./usePlayer";

// The station a listener tuned to survives a reload (P8): kept in this browser, Main when it no longer plays anything.
const loadSchedule = vi.fn((st: number): Promise<{ station: number; now: number; entries: unknown[] }> => Promise.resolve({ station: st, now: Math.floor(Date.now() / 1000), entries: [] }));
vi.mock("../lib/catalog", () => ({
  loadOnAir: () => Promise.resolve(undefined),
  loadSchedule: (st: number) => loadSchedule(st),
  audioURLs: (t: { audio: string }) => [t.audio],
}));
vi.mock("../lib/refs", () => ({ want: () => Promise.resolve(), dropBucket: () => undefined }));

const cat = (tracks8: number) => ({
  byId: new Map([[1, { id: 1, audio: "https://media.example/1.mp3", duration: 300 }]]),
  tracks: [], genres: [],
  stations: [{ id: 0, name: "Main", tracks: 1, now: { track: 1, offset: 0 } }, { id: 8, name: "Lo-fi Beats", tracks: tracks8, now: { track: 1, offset: 0 } }],
}) as unknown as Catalog;

// Node's own localStorage shadows jsdom's here (as in session.test): an in-memory one.
const store = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });

beforeEach(() => {
  store.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  loadSchedule.mockClear();
});
afterEach(() => { vi.useRealTimers(); });

describe("usePlayer station", () => {
  it("opens on the station last tuned to, after a reload or on a page opened from a link", async () => {
    const first = renderHook(() => usePlayer(cat(318)));
    await act(() => vi.advanceTimersByTimeAsync(100));
    act(() => { first.result.current.goLive(8); });
    await act(() => vi.advanceTimersByTimeAsync(100));
    first.unmount();
    loadSchedule.mockClear();
    const { result } = renderHook(() => usePlayer(cat(318))); // the reload
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(result.current.station).toBe(8);
    expect(result.current.mode).toBe("live");
    expect(loadSchedule).toHaveBeenCalledWith(8);
    expect(result.current.playing).toBe(false); // shown, not played: autoplay waits for a click
  });

  it("falls back to Main when the kept station has nothing to play", async () => {
    localStorage.setItem("gnoradio.station", "8");
    const { result } = renderHook(() => usePlayer(cat(0)));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(result.current.station).toBe(0);
    expect(loadSchedule).not.toHaveBeenCalledWith(8);
  });

  // The next file is fetched ahead (WARM_S, 20 s, before it airs); a station change drops it: neither its timer
  // nor its download goes on for a station no longer listened to, even while the new station's schedule loads.
  it("drops the old station's warm-up on a station change", async () => {
    const files: HTMLAudioElement[] = [];
    const Real = window.Audio;
    vi.stubGlobal("Audio", class extends Real { constructor() { super(); files.push(this); } });
    const entry = (track: number, start: number, end: number) => ({ track, start, end, offset: 0, queued: false, by: "", note: "", title: "" });
    const two = { ...cat(318), byId: new Map([[1, { id: 1, audio: "https://media.example/1.mp3", duration: 300 }], [2, { id: 2, audio: "https://media.example/2.mp3", duration: 300 }], [3, { id: 3, audio: "https://media.example/3.mp3", duration: 300 }]]) } as unknown as Catalog;
    // Station 0: track 1 on air, track 2 from 30 s on (warmed 10 s after the read); station 8's never comes (RPC down).
    loadSchedule.mockImplementation((st: number) => {
      const n = Math.floor(Date.now() / 1000);
      return st === 0 ? Promise.resolve({ station: 0, now: n, entries: [entry(1, n - 10, n + 30), entry(2, n + 30, n + 330)] })
        : new Promise((r) => { held.push(() => { r({ station: 8, now: n, entries: [] }); }); });
    });
    const held: (() => void)[] = [];
    const warm = (n: number) => files.filter((a) => a.getAttribute("src") === `https://media.example/${String(n)}.mp3`);
    try {
      const { result, unmount } = renderHook(() => usePlayer(two));
      await act(() => vi.advanceTimersByTimeAsync(100));
      // The timer: tuned away 5 s in, track 2's warm-up (due 10 s in) never fetches.
      act(() => { result.current.goLive(0); });
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      act(() => { result.current.goLive(8); });
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(warm(2)).toHaveLength(0);
      // The download: back on station 0 (its schedule read again), track 2 is warmed; tuning away aborts it.
      act(() => { result.current.goLive(0); });
      await act(() => vi.advanceTimersByTimeAsync(11_000));
      expect(warm(2)).toHaveLength(1);
      const [fetching] = warm(2);
      act(() => { result.current.goLive(8); });
      expect(fetching?.getAttribute("src")).toBeNull();
      unmount();
      held.forEach((f) => { f(); });
      await act(() => vi.advanceTimersByTimeAsync(100));
    } finally {
      vi.unstubAllGlobals();
      vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
    }
  });
});
