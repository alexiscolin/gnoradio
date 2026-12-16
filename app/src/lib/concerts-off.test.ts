import { afterEach, describe, expect, it, vi } from "vitest";

// A mainnet build (VITE_NETWORK=mainnet): no concert or ticket entry point (lib/network.ts concertsOn).
// scripts/check-bundle.sh proves the same on the built bundle.
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

const load = async (network: string) => {
  vi.stubEnv("VITE_NETWORK", network);
  vi.resetModules();
  const [gno, f, gk] = await Promise.all([import("./gno"), import("./features"), import("./gnokey")]);
  const go = f.AUDIENCES.flatMap((a) => [...a.cards, ...a.more]).map((x) => JSON.stringify(x.go));
  return { on: gno.CONCERTS, go, money: f.moneyRows({ support: false, ticketFee: false }).map((r) => r[0]), gas: gk.gasFor("BuyTicket") };
};

describe("concerts flag", () => {
  it("mainnet: no concert card, ticket row or ticket gas", async () => {
    const m = await load("mainnet");
    expect(m.on).toBe(false);
    expect(m.go.filter((g) => /concerts|me-tickets|CreateEvent/.test(g))).toEqual([]);
    expect(m.money).not.toContain("Paid concert ticket");
    expect(m.gas).toBe(40_000_000);
  });

  it("onyx: concerts on", async () => {
    const o = await load("onyx");
    expect(o.on).toBe(true);
    expect(o.go.filter((g) => g.includes("concerts")).length).toBeGreaterThan(0);
    expect(o.money).toContain("Paid concert ticket");
    expect(o.gas).toBe(50_000_000);
  });
});
