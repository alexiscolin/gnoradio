import { describe, expect, it } from "vitest";
import { NO_FILTER, almostFull, byMonth, canBuyMore, cities, cityOf, filterConcerts, ticketQuote, ticketStatus } from "./concerts";
import type { ConcertEvent } from "./types";

const at = (iso: string) => Date.parse(iso) / 1000;
const ev = (id: number, venue: string, start: string, price = 0, capacity = 100, sold = 0): ConcertEvent =>
  ({ id, artist: id, title: `Show ${String(id)}`, venue, link: "", start: at(start), price, capacity, sold, cancelled: false, fee: undefined });

const list = [
  ev(1, "Le Sucre, Lyon", "2026-10-10T20:00:00Z"),
  ev(2, "Paloma, Nîmes", "2026-10-24T21:00:00Z", 5_000_000),
  ev(3, "La Station, Paris", "2026-11-20T21:00:00Z", 2_000_000),
  ev(4, "Somewhere", "2026-11-21T21:00:00Z"),
];
const name = (id: number) => (id === 3 ? "Lea Kosmos" : "Other");
const now = at("2026-10-07T12:00:00Z");

describe("concerts", () => {
  it("reads the city after the last comma", () => {
    expect(cityOf("Le Sucre, Lyon")).toBe("Lyon");
    expect(cityOf("Somewhere")).toBe("");
    expect(cities(list)).toEqual(["Lyon", "Nîmes", "Paris"]);
  });

  it("filters by search, chips and city", () => {
    const ids = (f: Partial<typeof NO_FILTER>) => filterConcerts(list, { ...NO_FILTER, ...f }, name, now).map((e) => e.id);
    expect(ids({})).toEqual([1, 2, 3, 4]);
    expect(ids({ q: "kosmos" })).toEqual([3]);
    expect(ids({ q: "lyon" })).toEqual([1]);
    expect(ids({ when: "week" })).toEqual([1]);
    expect(ids({ when: "month" })).toEqual([1, 2]);
    expect(ids({ free: true })).toEqual([1, 4]);
    expect(ids({ city: "Paris" })).toEqual([3]);
    expect(ids({ city: "Paris", free: true })).toEqual([]);
    expect(ids({ day: "2026-11-21" })).toEqual([4]);
  });

  it("groups by month", () => {
    expect(byMonth(list).map((g) => [g.month, g.events.map((e) => e.id)])).toEqual([["October 2026", [1, 2]], ["November 2026", [3, 4]]]);
  });

  it("flags almost full concerts", () => {
    expect(almostFull(ev(1, "", "2026-10-10T20:00:00Z", 0, 2, 1))).toBe("Almost full · 1 left");
    expect(almostFull(ev(1, "", "2026-10-10T20:00:00Z", 0, 400, 362))).toBe("Almost full · 38 left");
    expect(almostFull(ev(1, "", "2026-10-10T20:00:00Z", 0, 100, 50))).toBe("");
    expect(almostFull(ev(1, "", "2026-10-10T20:00:00Z", 0, 1, 1))).toBe("");
  });
  it("gives a held ticket one status everywhere: checked in, cancelled, over once the door closed, else valid", () => {
    const e = ev(1, "Lyon", "2026-10-10T20:00:00Z");
    const start = e.start;
    const valid = { attended: false };
    expect(ticketStatus(valid, e, start)).toBe("Valid");
    expect(ticketStatus(valid, e, start + 12 * 3600)).toBe("Valid");
    expect(ticketStatus(valid, e, start + 12 * 3600 + 1)).toBe("Over");
    expect(ticketStatus(valid, { ...e, cancelled: true }, start - 86400)).toBe("Cancelled");
    expect(ticketStatus({ attended: true }, { ...e, cancelled: true }, start)).toBe("Checked in");
    expect(ticketStatus(valid, undefined, start)).toBe("Valid"); // still loading its concert
  });
  it("counts the wallet's tickets against the realm's limit: 1 free, 4 paid", () => {
    const free = ev(1, "Lyon", "2026-10-10T20:00:00Z");
    const paid = ev(2, "Lyon", "2026-10-10T20:00:00Z", 1_000_000);
    const held = (event: number, n: number) => Array.from({ length: n }, () => ({ event }));
    expect(canBuyMore(free, [])).toBe(true);
    expect(canBuyMore(free, held(1, 1))).toBe(false);
    expect(canBuyMore(free, held(2, 3))).toBe(true);
    expect(canBuyMore(paid, held(2, 3))).toBe(true);
    expect(canBuyMore(paid, held(2, 4))).toBe(false);
  });
  it("quotes everything a ticket costs, with the measured deposit", () => {
    expect(ticketQuote(1_000_000, 100_000, 50_000)).toBe("1 GNOT to the artist + 0.1 GNOT service fee + about 0.05 GNOT network fee, and about 0.25 GNOT locked as storage deposit (0.5 for your first ticket).");
    expect(ticketQuote(0, 0, 50_000)).toBe("Free: about 0.05 GNOT network fee, and about 0.25 GNOT locked as storage deposit (0.5 for your first ticket).");
  });
});
