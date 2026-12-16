import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Catalog, ConcertEvent, OwnedTicket } from "../lib/types";
import type { Actions } from "../player/useActions";
import type { Player } from "../player/usePlayer";
import { Concerts } from "./Detail";

// The tickets the shown address holds, and the concerts read one by one (a cancelled one is not listed).
const held = vi.hoisted(() => ({ tickets: [] as OwnedTicket[], by: "" }));
vi.mock("../lib/community", async (orig) => ({
  ...(await orig<object>()),
  loadTicketsOf: (a: string) => { held.by = a; return Promise.resolve(held.tickets); },
  useEvents: () => new Map([[9, { ...event, id: 9, title: "Gone Show", cancelled: true }]]),
}));
afterEach(() => { cleanup(); held.tickets = []; held.by = ""; vi.unstubAllGlobals(); });

const event: ConcertEvent = { id: 7, artist: 1, title: "Night Show", venue: "Lyon", link: "", start: 4_000_000_000, price: 5_000_000, capacity: 100, sold: 3, cancelled: false, fee: undefined };
const free: ConcertEvent = { ...event, id: 8, title: "Free Show", price: 0 };
const cat = {
  tracks: [], byId: new Map(), artists: new Map([[1, { id: 1, name: "Lea", owner: "g1lea", verified: true, tracks: [] }]]),
  albums: [], playlists: [], genres: [], stations: [], events: [event, free], admin: "",
} as unknown as Catalog;
const player = { playList: vi.fn(), goLive: vi.fn() } as unknown as Player;
const ME = "g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5";
const actions = (wallet: object = { state: { status: "none" } }, unconfirmed = {}) => ({ pending: "", unconfirmed, wallet, buyTicket: vi.fn() }) as unknown as Actions;
const tk = (id: number, ev: number) => ({ id, event: ev, serial: 1, attended: false });

describe("Concerts", () => {
  it("is the page's h1, and quotes the whole cost and the no-refund rule before the Buy button", () => {
    render(<Concerts cat={cat} go={vi.fn()} player={player} actions={actions()} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/Concerts/);
    const buy = screen.getByRole("button", { name: /^Buy · 5 GNOT/ });
    const note = document.getElementById(buy.getAttribute("aria-describedby") ?? "");
    expect(note?.textContent).toMatch(/^5 GNOT to the artist \+ about 0\.05 GNOT network fee, and about 0\.25 GNOT locked as storage deposit \(0\.5 for your first ticket\)\./);
    expect(note?.textContent).toMatch(/straight to the artist: if the concert is cancelled, only the artist can refund you/);
    expect(note && note.compareDocumentPosition(buy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps Buy disabled while a purchase is unconfirmed, says to check My tickets, and re-checks on demand", () => {
    const recheck = vi.fn();
    render(<Concerts cat={cat} go={vi.fn()} player={player} actions={actions(undefined, { "buy:7": recheck })} />);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Buy · 5 GNOT/ }).disabled).toBe(true);
    expect(screen.getByText(/Check My tickets before buying again/)).toBeTruthy();
    screen.getByRole("button", { name: "Check again" }).click();
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Get a free ticket" }).disabled).toBe(false); // only that concert waits
  });

  it("shows a gnokey signer's tickets, a cancelled one as cancelled, and no second free ticket", async () => {
    // the address given in the gnokey sheet
    vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "gnoradio.gnokeyAddress" ? ME : null), setItem: vi.fn() });
    held.tickets = [tk(3, 9), tk(4, 8)];
    render(<Concerts cat={cat} go={vi.fn()} player={player} actions={actions({ state: { status: "none" }, signer: "gnokey" })} />);
    expect(await screen.findByText(/Gone Show/)).toBeTruthy();
    expect(held.by).toBe(ME);
    expect(screen.getByText(/#1 · Cancelled/)).toBeTruthy();
    expect(screen.getByText(/#1 · Valid/)).toBeTruthy(); // the free one, still valid
    const got = screen.getByRole("button", { name: "You have your free ticket" });
    expect((got as HTMLButtonElement).disabled).toBe(true);
  });
});
