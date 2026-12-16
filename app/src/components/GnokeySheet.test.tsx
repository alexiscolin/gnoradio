import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REALMS } from "../lib/realms";
import { GnokeySheet } from "./GnokeySheet";

const price = vi.fn(() => Promise.resolve({ ugnot: 1, gas: 1000 }));
vi.mock("../lib/gnokey", async (orig) => ({ ...(await orig<object>()), gasPrice: () => price() }));
afterEach(cleanup);

describe("GnokeySheet", () => {
  it("reads the fee again after an \"insufficient fees\", for a command at the new price", async () => {
    render(<GnokeySheet label="Like" call={{ pkg: REALMS.catalog, func: "Like", args: ["1"] }} onClose={() => undefined} />);
    expect(await screen.findByText(/-gas-fee 40000ugnot -gas-wanted 40000000/)).toBeTruthy();
    price.mockResolvedValueOnce({ ugnot: 2, gas: 1000 }); // a full block raised the price
    fireEvent.click(screen.getByRole("button", { name: "read the fee again" }));
    expect(await screen.findByText(/-gas-fee 80000ugnot -gas-wanted 40000000/)).toBeTruthy();
  });
  it("quotes a ticket's cost, deposit and no-refund rule before the command", () => {
    render(<GnokeySheet label="Ticket" call={{ pkg: REALMS.tickets, func: "BuyTicket", args: ["4"], send: 2_500_000 }} onClose={() => undefined} />);
    const quote = screen.getByText(/It sends 2\.5 GNOT/);
    expect(quote.textContent).toMatch(/about 0\.25 GNOT locked as storage deposit \(0\.5 for your first ticket\).*only the artist can refund you/);
    expect(quote.compareDocumentPosition(screen.getByRole("button", { name: "Copy command" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
