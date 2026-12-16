import { afterEach, describe, expect, it, vi } from "vitest";
import { concertsOn, endpoints, isNetwork, releaseDelayHours, serverChainId, serverRPC } from "./network";

describe("endpoints", () => {
  it("presets each network", () => {
    expect(endpoints({ VITE_NETWORK: "mainnet" }, "dev")).toEqual({
      network: "mainnet", chainId: "gnoland-1", rpc: "https://rpc.gno.land:443", walletRpc: "https://rpc.gno.land:443", gnoweb: "https://gno.land",
    });
    expect(endpoints({ VITE_NETWORK: "onyx" }, "dev")).toMatchObject({ chainId: "onyx-1", rpc: "https://rpc.onyx.testnets.gno.land:443", gnoweb: "https://onyx.testnets.gno.land" });
    expect(endpoints({}, "dev", "10.0.0.2")).toEqual({
      network: "dev", chainId: "dev", rpc: "/rpc", walletRpc: "http://10.0.0.2:27157", gnoweb: "http://10.0.0.2:8911",
    });
  });

  it("falls back when VITE_NETWORK is unset or unknown", () => {
    expect(endpoints({}, "onyx").chainId).toBe("onyx-1");
    expect(endpoints({ VITE_NETWORK: "gnoland1" }, "onyx").network).toBe("onyx");
  });

  it("lets each variable override its preset value", () => {
    const e = endpoints({ VITE_NETWORK: "mainnet", VITE_RPC: "/rpc", VITE_GNOWEB: "https://example.org" }, "dev");
    expect(e).toMatchObject({ chainId: "gnoland-1", rpc: "/rpc", walletRpc: "https://rpc.gno.land:443", gnoweb: "https://example.org" });
  });

  it("turns concerts off on mainnet only", () => {
    expect(concertsOn("mainnet")).toBe(false);
    for (const n of ["onyx", "dev", undefined, "", "gnoland1"]) expect(concertsOn(n)).toBe(true);
  });

  it("knows each network's data.DELAY: onyx's data realm keeps 72 h, the source 12 h", () => {
    expect(releaseDelayHours("onyx")).toBe(72);
    expect(releaseDelayHours("mainnet")).toBe(12);
    expect(releaseDelayHours("dev")).toBe(12);
  });

  it("names only the three presets as networks (a production build refuses the rest)", () => {
    for (const n of ["dev", "onyx", "mainnet"]) expect(isNetwork(n)).toBe(true);
    for (const n of [undefined, "", "gnoland1", "Mainnet"]) expect(isNetwork(n)).toBe(false);
  });
});

describe("netlify/'s network", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it("throws when VITE_NETWORK is unset or unknown at run time, never falls back to onyx", () => {
    for (const v of ["", "gnoland1"]) {
      vi.stubEnv("VITE_NETWORK", v);
      expect(() => serverRPC()).toThrow(/VITE_NETWORK/);
      expect(() => serverChainId()).toThrow(/Builds and Functions/);
    }
  });
  it("follows VITE_NETWORK, and VITE_WALLET_RPC / VITE_CHAIN_ID over it", () => {
    vi.stubEnv("VITE_NETWORK", "mainnet");
    expect([serverRPC(), serverChainId()]).toEqual(["https://rpc.gno.land:443", "gnoland-1"]);
    vi.stubEnv("VITE_WALLET_RPC", "https://rpc.example");
    vi.stubEnv("VITE_CHAIN_ID", "test-1");
    expect([serverRPC(), serverChainId()]).toEqual(["https://rpc.example", "test-1"]);
  });
});
