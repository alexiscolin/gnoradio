// Concerts page helpers: city chips, filters, month groups, seats left.
import { gnot } from "./format";
import type { ConcertEvent, OwnedTicket } from "./types";

export interface ConcertFilter {
  readonly q: string;
  readonly when: "" | "week" | "month";
  readonly free: boolean;
  readonly city: string;
  readonly day: string; // "2026-12-13" (UTC, like the times on the page), "" for any day
}

export const NO_FILTER: ConcertFilter = { q: "", when: "", free: false, city: "", day: "" };

/** cityOf reads the city from a venue written "Place, City"; "" when there is no comma. */
export function cityOf(venue: string): string {
  const i = venue.lastIndexOf(",");
  return i < 0 ? "" : venue.slice(i + 1).trim();
}

/** cities lists the listings' cities once each, in date order. */
export const cities = (events: readonly ConcertEvent[]): string[] =>
  [...new Set(events.map((e) => cityOf(e.venue)).filter(Boolean))];

/** monthKey names the UTC month a concert starts in, as the times on the page are UTC. */
const monthKey = (start: number): string =>
  new Date(start * 1000).toLocaleDateString("en", { month: "long", year: "numeric", timeZone: "UTC" });

/**
 * filterConcerts keeps the concerts matching the search (artist, city, venue, title)
 * and the chips (and the calendar's day). "This week" is the next 7 days, "This month" the current UTC month.
 */
export function filterConcerts(events: readonly ConcertEvent[], f: ConcertFilter, artistName: (id: number) => string, now: number): ConcertEvent[] {
  const q = f.q.trim().toLowerCase();
  return events.filter((e) => {
    if (f.free && e.price > 0) return false;
    if (f.city && cityOf(e.venue) !== f.city) return false;
    if (f.when === "week" && !(e.start >= now - 6 * 3600 && e.start < now + 7 * 86400)) return false;
    if (f.when === "month" && monthKey(e.start) !== monthKey(now)) return false;
    if (f.day && new Date(e.start * 1000).toISOString().slice(0, 10) !== f.day) return false;
    return !q || [artistName(e.artist), e.venue, e.title].some((s) => s.toLowerCase().includes(q));
  });
}

/** byMonth groups concerts under a "October 2026" heading, months in order of first appearance. */
export function byMonth(events: readonly ConcertEvent[]): { month: string; events: ConcertEvent[] }[] {
  const out = new Map<string, ConcertEvent[]>();
  for (const e of events) {
    const k = monthKey(e.start);
    out.set(k, [...(out.get(k) ?? []), e]);
  }
  return [...out].map(([month, list]) => ({ month, events: list }));
}

/** almostFull says "Almost full · N left" once 10% or 5 seats or fewer remain; "" otherwise. */
export function almostFull(e: ConcertEvent): string {
  const left = e.capacity - e.sold;
  return left > 0 && !e.cancelled && (left <= 5 || left <= e.capacity * 0.1) ? `Almost full · ${String(left)} left` : "";
}

/** CHECK_IN: how an artist checks a ticket in, in the app. */
export const CHECK_IN = "To check in a ticket, scan the holder's QR code at the door with your phone: the door page opens and walks you through it.";

/** REFUND_SHORT: the same, in one line on a ticket card. */
export const REFUND_SHORT = "The price goes straight to the artist: if the concert is cancelled, only the artist can refund you.";
/** REFUND: who sells the ticket, and who refunds it. */
export const REFUND = "The artist sells the ticket and runs the concert; if it is cancelled, ask the artist for a refund (tickets are not refunded automatically).";

/** DOOR_CLOSE: the door closes 12 hours after the start (tickets.checkInClose); the ticket is then over. */
const DOOR_CLOSE = 12 * 3600;

export type TicketStatus = "Checked in" | "Cancelled" | "Over" | "Valid";

/** ticketStatus is a held ticket's state, the same wherever it is shown: checked in, cancelled, over (door closed), or valid. */
export function ticketStatus(tk: Pick<OwnedTicket, "attended">, e: Pick<ConcertEvent, "cancelled" | "start"> | null | undefined, now: number): TicketStatus {
  if (tk.attended) return "Checked in";
  if (e?.cancelled) return "Cancelled";
  if (e && now > e.start + DOOR_CLOSE) return "Over";
  return "Valid";
}

/**
 * Storage deposit a ticket locks (GNOT), measured on a v1.8.1 devnet (2026-12-15): 0.50-0.54 for a
 * wallet's first ticket, 0.21-0.25 for the next ones and for a free ticket.
 */
const TICKET_DEPOSIT = 0.25;
const FIRST_TICKET_DEPOSIT = 0.5;
export const TICKET_LOCK = `about ${String(TICKET_DEPOSIT)} GNOT locked as storage deposit (${String(FIRST_TICKET_DEPOSIT)} for your first ticket)`;

/** canBuyMore: the wallet still may take a ticket of e (the realm allows 1 free or 4 paid per wallet). */
export const canBuyMore = (e: Pick<ConcertEvent, "id" | "price">, mine: readonly Pick<OwnedTicket, "event">[]): boolean =>
  mine.filter((tk) => tk.event === e.id).length < (e.price > 0 ? 4 : 1);

/**
 * ticketQuote is everything a ticket costs, said before the button: price, service fee, network fee
 * (networkFee, ugnot: BuyTicket's gas at the chain's floor price, what the gnokey command pays) and deposit.
 */
export function ticketQuote(price: number, fee: number, networkFee: number): string {
  const paid = price > 0 ? `${gnot(price)} to the artist${fee > 0 ? ` + ${gnot(fee)} service fee` : ""} + about` : "Free: about";
  return `${paid} ${gnot(networkFee)} network fee, and ${TICKET_LOCK}.`;
}
