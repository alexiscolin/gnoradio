// The same calls Adena signs, as a `gnokey maketx call` to paste in a terminal
// (gnoweb's $help and gno.golf use the same command). gnokey simulates first
// (-simulate test, its default since v1.8.1's gnokey at least): a call the realm
// refuses stops there and costs nothing. It still signs the -gas-wanted and
// -gas-fee written in the command, so the gas is a fixed ceiling per function,
// measured on a devnet with ~2x headroom; the fee is that gas at the chain's
// price (auth/gasprice: 1 ugnot per 1,000 gas on onyx and mainnet, read live:
// it rises when blocks fill), all of it kept by the chain once the tx is in a block.

import { CONCERTS, abciQuery, type Call } from "./gno";
import { isAddress } from "./proof";

const HEAVY: Readonly<Record<string, number>> = {
  // radio.Sync(20), the safety net anyone may call: simulated on the v1 devnet (2026-10-08, 5,000
  // tracks) at 62.8M with nothing new to import; 20 new tracks add about 22M (filetest).
  Sync: 100_000_000,
  // Measured on the v1 devnet (2026-10-08, 5,000 tracks): publish 24M, register 21-25M. radio.PublishTrack
  // also puts the track on its stations: +7.0M at 5,000 tracks, +7.3M at 20,000 (radio z_gas_publish
  // filetests), so about 32M on chain, under 60M.
  // Refresh measured 29.2M on the v1 devnet (global chain test, 2026-10-08).
  Refresh: 60_000_000,
  PublishTrack: 60_000_000,
  PublishPlaylist: 60_000_000,
  RegisterArtist: 60_000_000,
  // Picks: 32-36M (a listener's first 36M); a dedication or a sponsored pick adds ~4M (filetests). ~2x margin.
  Queue: 70_000_000,
  QueueAt: 70_000_000,
  QueueSponsored: 80_000_000,
  QueueSponsoredAt: 80_000_000,
  QueueWithNote: 80_000_000,
  QueueWithNoteAt: 80_000_000,
  // RestoreSlot runs the same refresh as Refresh (measured 39M on v1); TipOnAir 36.8M before the
  // picker-paid path, the plain tips less: kept well above.
  RestoreSlot: 100_000_000,
  TipOnAir: 80_000_000,
  Tip: 60_000_000,
  TipWithSupport: 60_000_000,
  // tickets.Present (the holder at the door): 20.8M on a v1.8.1 devnet (2026-12-15, 3,855 tracks; first and
  // repeat presents alike): the default 40M keeps the ~2x headroom (32M would be ~1.5x). CheckIn measured 23.4M there.
  ...(CONCERTS ? { Present: 40_000_000 } : {}),
  // Not measured yet (re-measure once live): radio.EditTrack rewrites a track record like PublishTrack
  // (24M) and, for a new genre or duration, runs Refresh (29.2M) in the same transaction: 100M, as
  // RestoreSlot. UpdatePlaylist rewrites a playlist like PublishPlaylist, TransferTicket moves an NFT and two
  // holder lists like BuyTicket (30M); CancelEvent and HideOwn write one record each, like the moderator's hide.
  EditTrack: 100_000_000,
  UpdatePlaylist: 60_000_000,
  ...(CONCERTS ? { TransferTicket: 50_000_000, CancelEvent: 40_000_000 } : {}),
  HideOwn: 40_000_000,
  // radio.RefreshArtist refreshes 50 of an artist's tracks a call: right after the artist is hidden or restored
  // every one of them changes on every station, 244M in the radio z_gas_refreshartist50 filetests (5,000
  // tracks; 227M at 20,000) plus ~20M a chain adds (Refresh: 9.3M there, 29.2M on the devnet): ~1.9x.
  // Only the no-simulation paths pay this whole ask: the gnokey command (and a session, which a moderator, the
  // one who refreshes after a hide, never holds). Adena gets no gas from the app (gno.ts sign: DoContract) and
  // sizes the fee from its own simulation, so a 1-track batch there costs what it burns.
  RefreshArtist: 500_000_000,
  // radio.HideOwnTrack: the hide plus the track's Refresh, 32.8M on a v1.8.1 chain (3,855 tracks): ~2x.
  HideOwnTrack: 70_000_000,
  // The full gas-wanted is charged, so small calls get tight limits (measured on the v1 devnet,
  // global chain test 2026-10-08): a paid ticket 30M, a vault withdrawal 7.5M, the fee 8.9M, the goal 11.7M.
  ...(CONCERTS ? { BuyTicket: 50_000_000 } : {}),
  VaultWithdraw: 15_000_000,
  ...(CONCERTS ? { SetServiceFee: 18_000_000 } : {}),
  SetMonthlyGoal: 24_000_000,
};

const ADDRESS_KEY = "gnoradio.gnokeyAddress";
/** gnokeyAddress is the address of the gnokey key the listener signs with, if they gave it (dedications are certified for it). */
export const gnokeyAddress = (): string => { try { return localStorage.getItem(ADDRESS_KEY) ?? ""; } catch { return ""; } };
/** holderAddress is whose tickets and activity to show: the connected wallet, else, signing with gnokey, the key's address given in the gnokey sheet. */
export const holderAddress = (wallet: string, signer: string): string =>
  wallet || (signer === "gnokey" && isAddress(gnokeyAddress()) ? gnokeyAddress() : "");
export const setGnokeyAddress = (a: string): void => { try { localStorage.setItem(ADDRESS_KEY, a.trim()); } catch { /* this visit only */ } };

/** gasFor is the gas a call may burn: 40M for a listener action (a like 19M, a ticket 25M on v1), more for the heavy ones. */
export const gasFor = (func: string): number => HEAVY[func] ?? 40_000_000;

/** GasPrice is the chain's price: ugnot per gas units (auth/gasprice). */
export interface GasPrice { readonly ugnot: number; readonly gas: number }
/** FLOOR_PRICE is onyx's and mainnet's price when blocks are not full, used until the live one is read. */
export const FLOOR_PRICE: GasPrice = { ugnot: 1, gas: 1000 };

/** gasPrice reads the chain's price now; FLOOR_PRICE when it cannot (the chain then answers "insufficient fees"). */
export async function gasPrice(): Promise<GasPrice> {
  try {
    const p = JSON.parse(await abciQuery("auth/gasprice")) as { gas?: unknown; price?: unknown };
    const ugnot = Number(/^(\d+)ugnot$/.exec(String(p.price))?.[1]);
    const gas = Number(p.gas);
    return ugnot > 0 && gas > 0 ? { ugnot, gas } : FLOOR_PRICE;
  } catch {
    return FLOOR_PRICE;
  }
}

/**
 * feeFor is the fee (ugnot) for that gas at price, no margin: the chain keeps the whole fee offered. A price
 * that rose since the read (a full block raises it by at least one unit: at the floor, 1 ugnot, it doubles)
 * fails with "insufficient fees": format.ts asks to try again, and the next read has the new price.
 */
export const feeFor = (gas: number, price: GasPrice = FLOOR_PRICE): number => Math.ceil((gas * price.ugnot) / price.gas);

/** shellQuote wraps a value in single quotes for bash or zsh; a quote inside becomes '\''. */
export const shellQuote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/** KEY_HOLDER stands in for the key name until the user types theirs. */
const KEY_HOLDER = "YOUR_KEY_NAME";

/** gnokeyCommand is the one-line `gnokey maketx call` for c, signed by the key named key. */
export function gnokeyCommand(c: Call, chainId: string, remote: string, key: string, price = FLOOR_PRICE): string {
  const gas = gasFor(c.func);
  return [
    "gnokey maketx call",
    `-pkgpath ${c.pkg}`,
    `-func ${c.func}`,
    ...c.args.map((a) => `-args ${shellQuote(a)}`),
    ...(c.send ? [`-send ${String(c.send)}ugnot`] : []),
    ...(c.maxDeposit ? [`-max-deposit ${String(c.maxDeposit)}ugnot`] : []),
    `-gas-fee ${String(feeFor(gas, price))}ugnot`,
    `-gas-wanted ${String(gas)}`,
    "-broadcast",
    `-chainid ${shellQuote(chainId)}`,
    `-remote ${shellQuote(remote)}`,
    shellQuote(key.trim() || KEY_HOLDER),
  ].join(" ");
}
