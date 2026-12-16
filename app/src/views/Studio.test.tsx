import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Catalog } from "../lib/types";
import type { Actions } from "../player/useActions";
import { Studio } from "./Community";

vi.mock("../lib/names", () => ({ useNames: () => () => "@alice" }));
vi.mock("../lib/community", async (orig) => ({ ...(await orig<object>()), loadFeeNext: () => Promise.resolve({ ugnot: 750_000, at: 1_800_000_000 }) }));

afterEach(cleanup);

const cat = { tracks: [], albums: [], playlists: [], artists: new Map(), stations: [{ id: 0, name: "Main" }], pending: 0 } as unknown as Catalog;

describe("Studio", () => {
  it("refreshes a long discography batch by batch, each click from where the last ended", () => {
    const refreshArtist = vi.fn();
    render(<Studio cat={cat} go={() => undefined} actions={{ refreshArtist } as unknown as Actions} />);
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "artist" } });
    fireEvent.change(screen.getByLabelText(/^Number/), { target: { value: "4" } });
    const btn = () => screen.getByRole("button", { name: /Refresh its tracks' station slots/ });
    fireEvent.click(btn());
    fireEvent.click(btn());
    expect(refreshArtist.mock.calls).toEqual([[4, 0], [4, 50]]);
    fireEvent.change(screen.getByLabelText(/^Number/), { target: { value: "5" } }); // another artist starts over
    fireEvent.click(btn());
    expect(refreshArtist).toHaveBeenLastCalledWith(5, 0);
  });

  it("A2 says a new ticket fee waits 72 hours and can be cancelled, and shows the pending one", async () => {
    render(<Studio cat={cat} go={() => undefined} actions={{ pending: "" } as unknown as Actions} />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText(/takes over 72 hours after you set it; until then you or the guardian can cancel it/)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/^Pending: 0\.75 GNOT from 15 Jan 2027.*CancelServiceFee/);
  });
});
