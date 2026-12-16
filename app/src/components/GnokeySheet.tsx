import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icons";
import { Help } from "./Help";
import { CHAIN_ID, CONCERTS, type Call, WALLET_RPC, hasAdena } from "../lib/gno";
import { REFUND_SHORT, TICKET_LOCK } from "../lib/concerts";
import { gnot } from "../lib/format";
import { FLOOR_PRICE, gasPrice, gnokeyAddress, gnokeyCommand, setGnokeyAddress } from "../lib/gnokey";

const KEY = "gnoradio.gnokeyName";
const savedKey = () => { try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; } };

/** GnokeySheet shows an action as the gnokey command that signs it, ready to copy. */
export function GnokeySheet({ label, call, onClose }: { readonly label: string; readonly call: Call; readonly onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open && typeof d.showModal === "function") d.showModal();
    return () => { d?.close(); };
  }, []);
  const [key, setKey] = useState(savedKey);
  const [copied, setCopied] = useState(false);
  const [price, setPrice] = useState(FLOOR_PRICE);
  useEffect(() => { void gasPrice().then(setPrice); }, []);
  const command = gnokeyCommand(call, CHAIN_ID, WALLET_RPC, key, price);
  const copy = async () => {
    await navigator.clipboard.writeText(command);
    setCopied(true);
    setTimeout(() => { setCopied(false); }, 1800);
  };
  return (
    <dialog ref={ref} className="sheet gnokey" aria-label={`${label} with gnokey`} onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet-body">
        <div className="sheet-head">
          <span><b>{label}</b> with gnokey</span>
          <Help text="gnokey is gno.land's command-line wallet. Your key stays in your terminal; GnoRadio only writes the command." more="https://docs.gno.land/users/interact-with-gnokey" />
          <button className="x" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
        </div>
        {!hasAdena() && <p className="muted small">No Adena in this browser: run this in a terminal where gnokey has your key.</p>}
        <label className="field">Your key name
          <input value={key} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={64} placeholder="gnokey list shows it"
            onChange={(e) => { setKey(e.target.value); try { localStorage.setItem(KEY, e.target.value.trim()); } catch { /* this visit only */ } }} />
        </label>
        <label className="field">Its address <span className="muted">for dedications</span>
          <input className="mono" defaultValue={gnokeyAddress()} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={40} placeholder="g1… (gnokey list shows it)"
            onChange={(e) => { setGnokeyAddress(e.target.value); }} />
        </label>
        {CONCERTS && call.func === "BuyTicket" && (
          <p className="small">{call.send ? `It sends ${gnot(call.send)} (the price and any service fee)` : "Free"}, pays the network fee written in it (-gas-fee), and leaves {TICKET_LOCK}.{call.send ? ` ${REFUND_SHORT}` : ""}</p>
        )}
        <pre className="mono gnokey-cmd">{command}</pre>
        <button className="send" onClick={() => void copy()}>{copied ? "Copied" : "Copy command"}</button>
        <p className="muted small">Paste it in a terminal and type your key's password. Done when it prints <b>OK!</b>; close this to refresh.</p>
        <p className="muted small">It says <b>insufficient fees</b>? The network fee rose: <button className="link" onClick={() => { setCopied(false); void gasPrice().then(setPrice); }}>read the fee again</button>, then copy the new command.</p>
        {call.func.startsWith("QueueWithNote") && <p className="muted small">Run it within 10 minutes: the dedication approval expires.</p>}
      </div>
    </dialog>
  );
}
