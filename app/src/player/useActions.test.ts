import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Call } from "../lib/gno";
import type { ConcertEvent, Track } from "../lib/types";
import { Landed } from "../lib/gno";
import { gnokeyCommand } from "../lib/gnokey";
import { DEPOSIT, MAX_DEPOSIT, UNCONFIRMED, useActions } from "./useActions";

// What reaches the signer: the realm, function, positional args and coins of each action.
const ME = "g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5";
const sent: Call[] = [];
// fail: what the next broadcasts throw after sending; held: what TicketsOfJSON answers, read by read.
const chain = vi.hoisted(() => ({ fail: [] as Error[], held: [] as (() => unknown[])[] }));
vi.mock("../lib/gno", async (orig) => ({
  ...(await orig<object>()),
  hasAdena: () => true,
  call: (_a: string, c: Call) => { sent.push(c); const f = chain.fail.shift(); return f ? Promise.reject(f) : Promise.resolve({ hash: "h", height: "1" }); },
  qeval: () => Promise.resolve(""),
  qjson: (_p: string, expr: string) => Promise.resolve(
    expr.startsWith("FeesJSON") ? { serviceFee: 500_000 } : expr.startsWith("TicketsOfJSON") ? (chain.held.length > 1 ? chain.held.shift() : chain.held[0])?.() ?? [] : []),
}));
vi.mock("../lib/session", () => ({ inSession: () => false, usableSession: () => Promise.resolve(false), sessionCall: vi.fn() }));
const wallet = vi.hoisted(() => ({ signer: "adena" }));
vi.mock("../wallet/useWallet", () => ({
  useWallet: () => ({ state: { status: "idle" }, ensure: () => Promise.resolve(ME), signer: wallet.signer, ask: vi.fn() }),
}));

const t = { id: 8, artist: 3 } as unknown as Track;

async function sign(f: (a: ReturnType<typeof useActions>) => void): Promise<Call | undefined> {
  sent.length = 0;
  const { result } = renderHook(() => useActions(() => undefined));
  await act(async () => { f(result.current); await new Promise((r) => setTimeout(r, 0)); });
  return sent[0];
}

describe("useActions encodes each call as the realm expects", () => {
  it("likes, picks, books and tips", async () => {
    const R = (await import("../lib/realms")).REALMS;
    expect(await sign((a) => { a.like(t); })).toEqual({ pkg: R.catalog, func: "Like", args: ["8"], send: undefined, maxDeposit: 170_000 });
    expect(await sign((a) => { a.queue(t, 3); })).toEqual({ pkg: R.radio, func: "Queue", args: ["3", "8"], send: undefined });
    expect(await sign((a) => { a.queue(t, 3, "", false, 1_800_000_000); })).toMatchObject({ func: "QueueAt", args: ["3", "8", "1800000000"] });
    expect(await sign((a) => { a.queue(t, 3, "", true); })).toMatchObject({ func: "QueueSponsored", args: ["3", "8"] });
    expect(await sign((a) => { a.tip(t, 1_000_000, 10); })).toEqual({ pkg: R.catalog, func: "TipWithSupport", args: ["8", "10"], send: 1_000_000 });
    expect(await sign((a) => { a.tip(t, 1_000_000, 0, 2, ME); })).toEqual({ pkg: R.radio, func: "TipOnAir", args: ["2", "8", "0", ME], send: 1_000_000 });
  });

  it("buys a ticket for price plus the fee read now, and withdraws from the vault account", async () => {
    const R = (await import("../lib/realms")).REALMS;
    expect(await sign((a) => { a.buyTicket({ id: 4, price: 2_000_000, fee: 500_000 } as ConcertEvent); })).toEqual({ pkg: R.tickets, func: "BuyTicket", args: ["4"], send: 2_500_000 });
    expect(await sign((a) => { a.withdrawPromo(3); })).toEqual({ pkg: R.data, func: "VaultWithdraw", args: ["catalog/00000003"], send: undefined });
    expect(await sign((a) => { a.reportNote(2, 1700, () => undefined); })).toMatchObject({ pkg: R.radio, func: "ReportNote", args: ["2", "1700"] });
  });
});

describe("C11 an artist hides their own track in one transaction", () => {
  it("a track goes through radio.HideOwnTrack (stations updated at once), an album through catalog.HideOwn", async () => {
    const R = (await import("../lib/realms")).REALMS;
    expect(await sign((a) => { a.hideOwn("track", 8, true); })).toEqual({ pkg: R.radio, func: "HideOwnTrack", args: ["8", "true"], send: undefined });
    expect(sent).toHaveLength(1); // no second Refresh signature
    expect(await sign((a) => { a.hideOwn("album", 2, false); })).toEqual({ pkg: R.catalog, func: "HideOwn", args: ["album", "2", "false"], send: undefined });
  });
});

describe("a ticket purchase", () => {
  const paid = { id: 4, price: 2_000_000, fee: 500_000 } as ConcertEvent;
  const tk = (id: number, event = 4) => ({ id, event, serial: 1, attended: false });
  afterEach(() => { chain.fail.length = 0; chain.held.length = 0; vi.useRealTimers(); });

  it("never pays a fee the button did not show", async () => {
    sent.length = 0;
    const { result } = renderHook(() => useActions(() => undefined));
    await act(async () => { result.current.buyTicket({ ...paid, fee: 0 }); await new Promise((r) => setTimeout(r, 0)); });
    expect(sent).toHaveLength(0);
    expect(result.current.toast?.text).toMatch(/service fee just changed: a ticket now costs 2\.5 GNOT/);
  });

  it("after a broadcast timeout, keeps Buy busy until the chain shows the ticket, and never buys twice", async () => {
    vi.useFakeTimers();
    sent.length = 0;
    chain.fail.push(new Error("timed out waiting for tx to be included in a block"));
    chain.held.push(() => [tk(2, 3)], () => [tk(2, 3)], () => [tk(9), tk(2, 3)]); // it lands after the first re-read
    const onDone = vi.fn();
    const { result } = renderHook(() => useActions(onDone));
    await act(async () => { result.current.buyTicket(paid); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.pending).toBe("buy:4");
    expect(result.current.toast?.text).toMatch(/may have gone through/);
    await act(async () => { result.current.buyTicket(paid); await vi.advanceTimersByTimeAsync(0); });
    expect(sent).toHaveLength(1); // the retry is refused while the first is unresolved
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(result.current.pending).toBe("");
    expect(result.current.toast?.text).toBe("Ticket · it went through");
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("when the chain cannot be read either, keeps Buy blocked until a re-check answers: never pays twice", async () => {
    vi.useFakeTimers();
    sent.length = 0;
    chain.fail.push(new Error("timed out waiting for tx to be included in a block"));
    chain.held.push(() => [tk(2)], () => { throw new Error("rpc down"); }); // read before the call, then the RPC is down
    const onDone = vi.fn();
    const { result } = renderHook(() => useActions(onDone));
    await act(async () => { result.current.buyTicket(paid); await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); }); // settle gave up long ago
    expect(result.current.pending).toBe("");
    expect(result.current.toast?.text).toBe(UNCONFIRMED);
    await act(async () => { result.current.unconfirmed["buy:4"]?.(); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.unconfirmed["buy:4"]).toBeTypeOf("function"); // still down: still blocked ("Check again")
    chain.held.length = 0;
    chain.held.push(() => [tk(9), tk(2)]); // the RPC is back: the first purchase had landed
    await act(async () => { result.current.buyTicket(paid); await vi.advanceTimersByTimeAsync(0); });
    expect(sent).toHaveLength(1); // a second tap pays nothing before a re-check
    await act(async () => { result.current.unconfirmed["buy:4"]?.(); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.unconfirmed).toEqual({});
    expect(result.current.toast?.text).toBe("Ticket · it went through");
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(1);
  });

  it("says so when nothing landed, then lets the listener try again", async () => {
    vi.useFakeTimers();
    sent.length = 0;
    chain.fail.push(new Error("context deadline exceeded"));
    chain.held.push(() => [tk(2)]);
    const { result } = renderHook(() => useActions(() => undefined));
    await act(async () => { result.current.buyTicket(paid); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.pending).toBe("buy:4");
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.current.pending).toBe("");
    expect(result.current.toast?.text).toMatch(/not on the chain after 30 s, so it probably did not go through/);
  });
});

describe("D13 a refusal says what it cost", () => {
  const toastAfter = async (f: (a: ReturnType<typeof useActions>) => void) => {
    const { result } = renderHook(() => useActions(() => undefined));
    await act(async () => { f(result.current); await new Promise((r) => setTimeout(r, 0)); });
    return result.current.toast?.text;
  };
  it("refused in its block: the network fee was paid, the coins it carried stayed", async () => {
    chain.fail.push(new Landed("catalog: you cannot tip your own track", 50_000));
    expect(await toastAfter((a) => { a.tip(t, 1_000_000, 0); })).toBe("You cannot tip your own track. It reached the chain, so the network fee (0.05 GNOT) was paid; the 1 GNOT stayed in your wallet.");
    chain.fail.push(new Landed("catalog: already liked", 0));
    expect(await toastAfter((a) => { a.like(t); })).toBe("You already like this track. It reached the chain, so the network fee was paid; nothing else left your wallet.");
  });
  it("refused before a block: nothing was sent", async () => {
    chain.fail.push(new Error("catalog: already liked"));
    expect(await toastAfter((a) => { a.like(t); })).toBe("You already like this track. Nothing was sent.");
  });
});

describe("D14 storage deposits: quoted from measurement, capped with max_deposit", () => {
  it("quotes a wallet's first like and first support at what they were measured to lock, and caps each", async () => {
    const { result } = renderHook(() => useActions(() => undefined));
    const watch = async (f: () => void) => {
      sent.length = 0;
      await act(async () => { f(); await new Promise((r) => setTimeout(r, 0)); });
      return sent[0];
    };
    // No like yet: the first one writes the wallet's records (up to 1,469 B measured).
    const like = await watch(() => { result.current.like(t); });
    expect(like?.maxDeposit).toBe(170_000);
    const sup = await watch(() => { result.current.support(1_000_000, true); });
    expect(sup?.maxDeposit).toBe(220_000);
    expect(DEPOSIT["First like"]).toBeGreaterThanOrEqual(0.147);
    expect(DEPOSIT["First follow"]).toBeGreaterThanOrEqual(0.0993);
    expect(DEPOSIT["First support"]).toBeGreaterThanOrEqual(0.193);
    for (const [k, first] of [["Like", "First like"], ["Follow", "First follow"], ["Support GnoRadio", "First support"]] as const) {
      expect(MAX_DEPOSIT[k]).toBeGreaterThan(DEPOSIT[first] ?? 1);
    }
  });
  it("caps the gnokey command the app builds too", async () => {
    wallet.signer = "gnokey";
    try {
      const { result } = renderHook(() => useActions(() => undefined));
      await act(async () => { result.current.like(t); await new Promise((r) => setTimeout(r, 0)); });
      const c = result.current.gnokey?.call;
      expect(c && gnokeyCommand(c, "test", "http://x", "k")).toContain("-max-deposit 170000ugnot");
    } finally { wallet.signer = "adena"; }
  });
});
