import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Catalog } from "../lib/types";
import type { Player } from "../player/usePlayer";
import { Stations } from "./Browse";

afterEach(cleanup);

const st = (id: number, name: string, tracks: number) => ({ id, name, genre: 0, tracks, now: { track: tracks ? 1 : 0, offset: 0 } });
const cat = {
  tracks: [{ id: 1 }], byId: new Map(), artists: new Map(), albums: [], playlists: [], genres: [],
  stations: [st(0, "Main", 10), st(8, "Lo-fi Beats", 5), st(21, "New this week", 0)], pending: 0, newFloor: 0, events: [], admin: "",
} as unknown as Catalog;
const playerOn = (station: number) => ({ goLive: vi.fn(), mode: "live", station }) as unknown as Player;

describe("Stations", () => {
  it("never shows a station with nothing to play (no dead control), and says so in sentence case", () => {
    render(<Stations cat={cat} player={playerOn(0)} go={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /New this week/ })).toBeNull();
    expect(screen.getAllByRole("button").every((b) => !(b as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getByText("2")).toBeTruthy(); // the count is of the stations shown
    expect(document.body.textContent).toContain("Choose");
    expect(document.body.textContent).toContain("a station");
  });

  it("a link to an empty station explains itself and tunes nothing", () => {
    const p = playerOn(0);
    render(<Stations cat={cat} player={p} go={vi.fn()} live={21} />);
    expect(p.goLive).not.toHaveBeenCalled();
    expect(screen.getByText(/New this week has no tracks yet/)).toBeTruthy();
  });

  it("on a /live/N page, choosing another station tunes it once and moves the address there", () => {
    const p = playerOn(8);
    const onLive = vi.fn();
    const { rerender } = render(<Stations cat={cat} player={p} go={vi.fn()} live={8} onLive={onLive} />);
    expect(p.goLive).toHaveBeenCalledWith(8); // the shared link tunes in on arrival
    fireEvent.click(screen.getByRole("button", { name: /^Main/ }));
    expect(onLive).toHaveBeenCalledWith(0);
    rerender(<Stations cat={cat} player={p} go={vi.fn()} live={0} onLive={onLive} />); // the page now at /live
    expect((p.goLive as ReturnType<typeof vi.fn>).mock.calls).toEqual([[8], [0]]); // not tuned a second time, never back to 8
  });
});
