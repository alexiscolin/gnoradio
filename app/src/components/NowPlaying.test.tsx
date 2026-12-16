import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Catalog } from "../lib/types";
import type { Actions } from "../player/useActions";
import { NOT_RESPONDING, type Player } from "../player/usePlayer";
import { NowPlaying } from "./NowPlaying";

vi.mock("../lib/names", () => ({ useNames: () => (a: string) => a }));

afterEach(cleanup);
vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));

const NOW = 1_800_000_000;
const track = { id: 1, title: "Song", artist: 1, artistName: "A", genre: 1, duration: 300, audio: "https://media.example/1.mp3", cover: "" };
const cat = {
  tracks: [track], byId: new Map([[1, track]]), artists: new Map([[1, { id: 1, owner: "g1owner" }]]),
  stations: [{ id: 0, name: "Main", genre: 0 }], genres: [{ id: 1, name: "Pop" }], admin: "g1admin",
} as unknown as Catalog;
const player = {
  audio: new Audio(), mode: "live", station: 0, current: 1, playing: true, buffering: false, error: "", synced: true,
  chainNow: () => NOW, entries: [{ track: 1, title: "Song", start: NOW - 10, end: NOW + 100, offset: 0, queued: true, by: "g1someone", note: "for you" }],
} as unknown as Player;
const actions = { wallet: { state: { status: "disconnected" } }, pending: "", say: () => undefined, liked: new Set() } as unknown as Actions;

describe("NowPlaying dedication", () => {
  it("can be held still by a tap or key, not only while a finger is down", () => {
    render(<NowPlaying cat={cat} player={player} actions={actions} saved={{ has: () => false, toggle: () => undefined }} open={false} onClose={() => undefined} go={() => undefined} openPick={() => undefined} openSupport={() => undefined} />);
    const hold = screen.getByRole("button", { name: "Hold the dedication still" });
    expect(hold.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(hold);
    expect(hold.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".dedic.still")).not.toBeNull();
    fireEvent.click(hold);
    expect(document.querySelector(".dedic.still")).toBeNull();
  });
});

describe("NowPlaying support link", () => {
  const withTrack = (t: Record<string, unknown>, artist: Record<string, unknown>) => {
    const tr = { ...track, ...t };
    const c = { ...cat, tracks: [tr], byId: new Map([[1, tr]]), artists: new Map([[1, { id: 1, owner: "", name: "Ana", verified: false, source: "", ...artist }]]) } as unknown as Catalog;
    const go = vi.fn();
    render(<NowPlaying cat={c} player={player} actions={actions} saved={{ has: () => false, toggle: () => undefined }} open={false} onClose={() => undefined} go={go} openPick={() => undefined} openSupport={() => undefined} />);
    return go;
  };

  it("has no link for an Audius pointer before its meta arrives, but the button to the artist page", () => {
    const go = withTrack({ origin: "audius", audio: "audius:Ab1", source: "", artistName: "Audius artist" }, {});
    expect(document.querySelector("a.support")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Support Ana: tips open once they verify their profile" })); // starts with the visible word
    expect(go).toHaveBeenCalledWith({ k: "artist", id: 1 });
  });

  it("links a pointer to its platform once there is a real URL, Audius and Jamendo alike", () => {
    withTrack({ origin: "audius", audio: "audius:Ab1", source: "https://audius.co/nt/x" }, {});
    expect(screen.getByRole("link", { name: "Support on Audius" }).getAttribute("href")).toBe("https://audius.co/nt/x");
    cleanup();
    withTrack({ origin: "jamendo", audio: "jamendo:42", source: "https://www.jamendo.com/track/42" }, {});
    expect(screen.getByRole("link", { name: "Support on Jamendo" }).getAttribute("href")).toBe("https://www.jamendo.com/track/42");
    cleanup();
    withTrack({ origin: "jamendo", audio: "jamendo:42", source: "" }, {});
    expect(document.querySelector("a.support")).toBeNull();
  });
});

describe("NowPlaying up next", () => {
  it("names a pointer by its catalog title, not the schedule's placeholder", () => {
    const named = { ...track, id: 2, title: "Real Jamendo Name", origin: "jamendo", audio: "jamendo:42" };
    const c = { ...cat, tracks: [track, named], byId: new Map([[1, track], [2, named]]) } as unknown as Catalog;
    const p = { ...player, entries: [...player.entries, { track: 2, title: "Jamendo track", start: NOW + 100, end: NOW + 400, offset: 0, queued: false, by: "", note: "" }] } as unknown as Player;
    render(<NowPlaying cat={c} player={p} actions={actions} saved={{ has: () => false, toggle: () => undefined }} open={false} onClose={() => undefined} go={() => undefined} openPick={() => undefined} openSupport={() => undefined} />);
    const row = document.querySelector(".upnext .row");
    expect(row?.textContent).toContain("Real Jamendo Name");
    expect(row?.textContent).not.toContain("Jamendo track");
  });
});

describe("NowPlaying live alert", () => {
  const show = (p: Partial<Player>) =>
    render(<NowPlaying cat={cat} player={{ ...player, ...p }} actions={actions} saved={{ has: () => false, toggle: () => undefined }} open={false} onClose={() => undefined} go={() => undefined} openPick={() => undefined} openSupport={() => undefined} />);
  it("says the next track starts on its own while the radio waits for it", () => {
    show({ error: NOT_RESPONDING, playing: true });
    expect(screen.getByRole("alert").textContent).toBe(`${NOT_RESPONDING} The next track starts on its own.`);
  });
  it("promises nothing once the listener stopped", () => {
    show({ error: NOT_RESPONDING, playing: false });
    expect(screen.getByRole("alert").textContent).toBe(NOT_RESPONDING);
  });
});

describe("NowPlaying for every listener", () => {
  const two = { id: 2, title: "Next one", artist: 1, artistName: "Bo", genre: 1, duration: 200, audio: "https://media.example/2.mp3", cover: "" };
  const c = { ...cat, tracks: [track, two], byId: new Map([[1, track], [2, two]]) } as unknown as Catalog;
  const show = (p: Partial<Player>) => render(<NowPlaying cat={c} player={{ ...player, ...p }} actions={actions} saved={{ has: () => false, toggle: () => undefined }} open={false} onClose={() => undefined} go={() => undefined} openPick={() => undefined} openSupport={() => undefined} />);

  it("names the artist of each track up next", () => {
    show({ entries: [...player.entries, { track: 2, title: "Next one", start: NOW + 100, end: NOW + 300, offset: 0, queued: false, by: "", note: "" }] });
    expect(document.querySelector(".upnext .row")?.textContent).toContain("Next one · Bo");
  });

  it("says the track playing to screen readers, politely and only while it plays", () => {
    show({});
    const live = document.querySelector("[aria-live=polite].now-live");
    expect(live?.textContent).toBe("Now playing: Song by A");
    cleanup();
    show({ playing: false });
    expect(document.querySelector(".now-live")?.textContent).toBe("");
  });

  it("is reached by a skip link: its Listen button has the id the link names", () => {
    show({ playing: false });
    expect(document.getElementById("listen")?.getAttribute("aria-label")).toBe("Listen live");
  });
});

describe("NowPlaying loading (P7)", () => {
  it("on with no sound yet: the button says loading and the dial shows the chain's second, not 00:00", () => {
    render(<NowPlaying cat={cat} player={{ ...player, buffering: true }} actions={actions} saved={{ has: () => false, toggle: () => undefined }} open={false} onClose={() => undefined} go={() => undefined} openPick={() => undefined} openSupport={() => undefined} />);
    const b = screen.getByRole("button", { name: "Stop listening (loading)" });
    expect(b.getAttribute("aria-busy")).toBe("true");
    expect(b.textContent).toContain("Loading…");
    expect(screen.getByRole("img", { name: /^0:10 · / })).toBeTruthy(); // the entry started 10 s ago
  });
});
