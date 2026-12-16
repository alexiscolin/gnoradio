import { afterEach, describe, expect, it, vi } from "vitest";
import { REALMS } from "./gno";
import { FLOOR_PRICE, feeFor, gasFor, gasPrice, gnokeyCommand, holderAddress, setGnokeyAddress, shellQuote } from "./gnokey";

const ON = ["onyx-1", "https://rpc.onyx.testnets.gno.land:443"] as const;

describe("gnokeyCommand", () => {
  it("writes the gnoweb-style call for a listener action", () => {
    expect(gnokeyCommand({ pkg: REALMS.catalog, func: "Like", args: ["12"] }, ...ON, "alice")).toBe(
      "gnokey maketx call -pkgpath gno.land/r/gnoradio/catalog/v1 -func Like -args '12' -gas-fee 40000ugnot -gas-wanted 40000000 -broadcast -chainid 'onyx-1' -remote 'https://rpc.onyx.testnets.gno.land:443' 'alice'",
    );
  });
  it("sends coins only when the call is payable", () => {
    const tip = gnokeyCommand({ pkg: REALMS.catalog, func: "TipWithSupport", args: ["3", "10"], send: 2_500_000 }, ...ON, "alice");
    expect(tip).toContain("-args '3' -args '10' -send 2500000ugnot -gas-fee");
    expect(gnokeyCommand({ pkg: REALMS.catalog, func: "Like", args: ["1"], send: 0 }, ...ON, "alice")).not.toContain("-send");
  });
  it("D14 caps the storage deposit when the call says how much it may lock", () => {
    expect(gnokeyCommand({ pkg: REALMS.catalog, func: "Like", args: ["1"], maxDeposit: 170_000 }, ...ON, "alice")).toContain("-args '1' -max-deposit 170000ugnot -gas-fee");
  });
  it("quotes arguments so the shell passes them through untouched", () => {
    const bio = `It's "live" $HOME; rm -rf / \`x\` & more\nline two`;
    const cmd = gnokeyCommand({ pkg: REALMS.catalog, func: "RegisterArtist", args: ["Léa", bio] }, ...ON, "my key");
    expect(cmd).toContain(`-args 'Léa' -args 'It'\\''s "live" $HOME; rm -rf / \`x\` & more\nline two'`);
    expect(cmd.endsWith(" 'my key'")).toBe(true);
    expect(gnokeyCommand({ pkg: REALMS.catalog, func: "Report", args: ["track", "1", ""] }, ...ON, "k")).toContain("-args '1' -args '' -gas-fee");
  });
  it("names the chain and the node, and holds a place for the key", () => {
    const cmd = gnokeyCommand({ pkg: REALMS.radio, func: "Sync", args: ["20"] }, "gnoland-1", "https://rpc.gno.land:443", "  ");
    expect(cmd).toContain("-chainid 'gnoland-1' -remote 'https://rpc.gno.land:443' 'YOUR_KEY_NAME'");
    expect(cmd).toContain(`-gas-fee ${String(feeFor(gasFor("Sync")))}ugnot -gas-wanted 100000000`);
  });
});

describe("shellQuote", () => {
  it("closes, escapes and reopens around a single quote", () => {
    expect(shellQuote("a'b")).toBe(`'a'\\''b'`);
  });
});

describe("fees", () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const node = (data: string | null, Error: unknown = null) => vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ result: { response: { ResponseBase: { Error, Data: data === null ? null : btoa(data), Log: "" } } } })));

  it("pay the gas at the chain's price, no margin (the chain keeps it all)", () => {
    expect(feeFor(40_000_000)).toBe(40_000);
    expect(feeFor(20_000_001)).toBe(20_001); // rounded up, never under the price
    expect(feeFor(40_000_000, { ugnot: 3, gas: 1000 })).toBe(120_000);
    expect(gnokeyCommand({ pkg: REALMS.catalog, func: "Like", args: ["1"] }, ...ON, "k", { ugnot: 3, gas: 1000 })).toContain("-gas-fee 120000ugnot -gas-wanted 40000000");
  });
  it("Present keeps the ~2x headroom over its 20.8M", () => {
    expect(gasFor("Present")).toBe(40_000_000);
  });
  it("RefreshArtist covers its 50-track batch (radio z_gas_refreshartist50 filetests) with 1.5x headroom", async () => {
    const { readFile } = await import("node:fs/promises");
    const gas = async (name: string) => Number(/\/\/ Gas:\n\/\/ (\d+)/.exec(
      await readFile(`../gno/r/gnoradio/radio/v1/filetests/z_gas_${name}_filetest.gno`, "utf8"))?.[1]);
    for (const k of ["5k", "20k"]) {
      const batch = await gas(`refreshartist50_${k}`) - await gas(`hideartist_${k}`); // the hide is the baseline
      expect(batch).toBeGreaterThan(100_000_000);
      expect(1.5 * (batch + 20_000_000)).toBeLessThan(gasFor("RefreshArtist")); // +20M: what a chain adds (Refresh)
    }
  });
  it("read the price from auth/gasprice, the floor when the node cannot say", async () => {
    node(JSON.stringify({ gas: "1000", price: "7ugnot" }));
    expect(await gasPrice()).toEqual({ ugnot: 7, gas: 1000 });
    node(JSON.stringify({ gas: "0", price: "7ugnot" }));
    expect(await gasPrice()).toEqual(FLOOR_PRICE);
    node(null, { "@type": "/std.InternalError" });
    expect(await gasPrice()).toEqual(FLOOR_PRICE);
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    expect(await gasPrice()).toEqual(FLOOR_PRICE);
  });
});

describe("holderAddress", () => {
  it("is the connected wallet, else the gnokey key's address when signing with gnokey", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
    const key = "g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5";
    setGnokeyAddress(key);
    expect(holderAddress("", "gnokey")).toBe(key);
    expect(holderAddress("g1wallet", "gnokey")).toBe("g1wallet");
    expect(holderAddress("", "adena")).toBe("");
    setGnokeyAddress("not an address");
    expect(holderAddress("", "gnokey")).toBe("");
    vi.unstubAllGlobals();
  });
});
