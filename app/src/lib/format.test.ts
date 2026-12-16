import { describe, expect, it } from "vitest";
import { bareTitle, clock, errorMessage, firstNonEmpty, fnv, gnot, hostOf, licenseLabel, licenseURL, noGnot, shortAddr, unclear, unescape } from "./format";

describe("format", () => {
  it("formats clocks", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(65.9)).toBe("1:05");
    expect(clock(-3)).toBe("0:00");
  });
  it("formats GNOT", () => {
    expect(gnot(1_000_000)).toBe("1 GNOT");
    expect(gnot(2_500_000)).toBe("2.5 GNOT");
  });
  it("shortens addresses", () => {
    expect(shortAddr("g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5")).toBe("g1jg8mt…sqf5");
    expect(shortAddr("short")).toBe("short");
  });
  it("links licenses to their text", () => {
    expect(licenseURL("CC-BY-SA-4.0")).toBe("https://creativecommons.org/licenses/by-sa/4.0/");
    expect(licenseURL("CC-BY-3.0-DE")).toBe("https://creativecommons.org/licenses/by/3.0/de/");
    expect(licenseURL("CC0-1.0")).toBe("https://creativecommons.org/publicdomain/zero/1.0/");
    expect(licenseURL("Audius-OML")).toBe("https://openaudiofoundation.org/open-music-license.pdf");
    expect(licenseURL("ALL-RIGHTS-RESERVED")).toBe("");
  });
  it("labels licenses", () => {
    expect(licenseLabel("CC-BY-SA-4.0")).toBe("CC BY SA 4.0");
    expect(licenseLabel("Audius-OML")).toBe("Audius Open Music License");
  });
  it("extracts hosts safely", () => {
    expect(hostOf("https://www.archive.org/details/x")).toBe("archive.org");
    expect(hostOf("not a url")).toBe("source");
  });
  it("matches the realm FNV-1a hash", () => {
    expect(fnv("")).toBe(2166136261);
    expect(fnv("a")).toBe(0xe40c292c);
  });
  it("picks the first non-empty string", () => {
    expect(firstNonEmpty(undefined, "", "b", "c")).toBe("b");
    expect(firstNonEmpty()).toBe("");
  });
  it("turns unknown errors into messages", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("x")).toBe("x");
  });
  it("words a wallet without GNOT for its chain, short enough for a phone's toast", () => {
    const a = "g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5";
    expect(noGnot(a, "gnoland-1")).toBe("g1jg8mt…sqf5 has no GNOT for the network fee. Send it some from a wallet that holds GNOT, then try again.");
    expect(noGnot(a, "onyx-1")).toBe("g1jg8mt…sqf5 has no GNOT for the network fee. Get free test GNOT at faucet.gno.land, then try again.");
    expect(noGnot(a, "dev")).toBe("g1jg8mt…sqf5 has no GNOT for the network fee. Send it some from the devnet's test1 key, then try again.");
    expect(noGnot(a)).not.toMatch(/faucet/); // an unknown chain: no promise of a faucet
    for (const c of ["gnoland-1", "onyx-1", "dev"]) expect(noGnot(a, c).length).toBeLessThanOrEqual(110); // three lines at 390 px
  });
  it("words the chain's answers to a wallet without GNOT, or a fee below the price", () => {
    const unknown = new Error("unknown address error: account g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5 does not exist");
    expect(errorMessage(unknown, "onyx-1")).toBe(noGnot("g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5", "onyx-1"));
    expect(errorMessage(new Error("insufficient fees; got: {Gas-Wanted: 40000000, Gas-Fee 40000ugnot}, fee required: ..."))).toBe("The network fee went up just now. Try again.");
    expect(errorMessage(new Error("insufficient funds to pay for fees; 0ugnot < 42000ugnot"))).toMatch(/^Not enough GNOT/);
  });
  it("tells an unanswered broadcast (it may have landed) from a clear refusal", () => {
    for (const m of ["context deadline exceeded", "timed out waiting for tx to be included in a block", "Failed to fetch", "NetworkError when attempting to fetch resource.", "RPC returned 504"])
      expect(unclear(new Error(m)), m).toBe(true);
    expect(unclear(new DOMException("signal timed out", "TimeoutError"))).toBe(true);
    for (const m of ["tickets: sold out", "insufficient funds to pay for fees", "Cancelled."])
      expect(unclear(new Error(m)), m).toBe(false);
  });
});

describe("unescape", () => {
  it("decodes a platform's entities, escaped once or several times, to text", () => {
    expect(unescape("Mercury &amp; The Architects")).toBe("Mercury & The Architects");
    expect(unescape("Mercury &amp;amp; The Architects")).toBe("Mercury & The Architects");
    expect(unescape("That&#039;s All I Need")).toBe("That's All I Need");
    expect(unescape("&quot;Hi&quot; &#x263A;")).toBe("\"Hi\" ☺");
  });
  it("yields text only: markup comes out as characters a screen shows, an unknown or invalid entity stays", () => {
    expect(unescape("&lt;img src=x onerror=alert(1)&gt;")).toBe("<img src=x onerror=alert(1)>");
    expect(unescape("&bogus; &#0; &#xD800; &#99999999;")).toBe("&bogus; &#0; &#xD800; &#99999999;");
    expect(unescape("R&B, no entity")).toBe("R&B, no entity");
  });
});

describe("bareTitle", () => {
  it("drops a leading track number", () => {
    expect(bareTitle("01 - Pose ton gun")).toBe("Pose ton gun");
    expect(bareTitle("03. La K-Bine - 10 Ans")).toBe("La K-Bine - 10 Ans");
    expect(bareTitle("20-  System 10")).toBe("System 10");
    expect(bareTitle("01.-Cumbia Guarare")).toBe("Cumbia Guarare");
    expect(bareTitle("1.morningtide")).toBe("morningtide");
    expect(bareTitle("5 - Sweet Morning")).toBe("Sweet Morning");
  });
  it("keeps a number that is the title", () => {
    for (const t of ["173-246", "4.5 billion years", "2 Unlimited", "99 Luftballons", "1-800-Dinosaur", "10.", "7", "Track 01 - x"]) expect(bareTitle(t)).toBe(t);
  });
});
