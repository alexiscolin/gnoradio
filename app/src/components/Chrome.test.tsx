import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Catalog } from "../lib/types";
import type { Player } from "../player/usePlayer";
import { MiniPlayer } from "./Chrome";

afterEach(cleanup);

const track = { id: 1, title: "Song", artist: 1, artistName: "A", genre: 1, duration: 300, audio: "https://media.example/1.mp3", cover: "" };
const cat = { tracks: [track], byId: new Map([[1, track]]), stations: [{ id: 0, name: "Main" }] } as unknown as Catalog;
const mini = (mode: string, playing: boolean, buffering = false) =>
  render(<MiniPlayer cat={cat} player={{ audio: new Audio(), mode, station: 0, current: 1, playing, buffering, toggle: () => undefined } as unknown as Player} onOpen={() => undefined} openPick={() => undefined} me="" />);

describe("MiniPlayer", () => {
  it("says what the full player says: the radio stops, the library pauses", () => {
    mini("live", true);
    expect(screen.getByRole("button", { name: "Stop listening" })).toBeTruthy();
    cleanup();
    mini("live", false);
    expect(screen.getByRole("button", { name: "Listen live" })).toBeTruthy();
    cleanup();
    mini("library", true);
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
  });

  it("P7 says it is loading while on with no sound yet, never a plain Stop over silence", () => {
    mini("live", true, true);
    const b = screen.getByRole("button", { name: "Stop listening (loading)" });
    expect(b.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByText("Loading…")).toBeTruthy();
  });
});
