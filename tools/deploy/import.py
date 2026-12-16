#!/usr/bin/env python3
"""Import the launch catalog (tools/curate/import_batch.json and pointers_batch.json) with your gnokey key.

    tools/deploy/import.py [--dry-run] [--password-once] <onyx|mainnet|local> <gnokey key name> <namespace> [batch.json ...]

As the catalog admin: catalog.CreateArtist for each artist not on chain yet, then
radio.ImportTracks for the tracks, BATCH at a time (each joins its stations in the same
transaction; the realms load once per batch, which is most of a single import's gas).
It also imports Audius and Jamendo pointers (tools/curate/pointers.py builds that batch:
no title, the app reads it from the platform). Give every batch in one run (the default: both):
a genre station plays its tracks in import order, so they are imported interleaved
(interleave), one artist never for hours in a row. It is resumable: artists are looked up by
name (catalog.ArtistByName), pointers by their platform id (ArtistByRef), tracks by their
audio on chain (catalog.TracksJSON) and in import_done.<net>.<namespace>.json next to the batch
(one file per network and namespace, "/" as "_"), so a rerun skips them, even those of a batch
that landed while gnokey reported a failure (an RPC timeout). The realms are those the data
realm names (data.Writer: catalog/v1, then v2 once a release took over).
It prints the cost up front. Each transaction is simulated first (gnokey -simulate only:
signed, run by the node, not sent), then sent with the gas the simulation used plus
GAS_MARGIN: the chain charges the whole fee offered, not the gas used. gnokey asks for your
password twice a call unless you pass --password-once (read once here, handed to gnokey on
stdin, never stored). On mainnet it refuses to sign while the data realm's guardian is empty or
its owner (docs/DEPLOY.md, Moving the guardian); --dry-run still prints the cost.
"""
import base64
import functools
import getpass
import json
import os
import re
import subprocess
import sys
import urllib.request

# Sign with mainnet's gnokey release (v1.8.1), the one tools/deploy/deploy.sh builds: the
# chains refuse what a gnokey older than v1.7.1 encodes. PATH's gnokey if it is not built yet.
GNOKEY = os.environ.get("GNOKEY") or (
    lambda p: p if os.access(p, os.X_OK) else "gnokey")(
    os.path.expanduser("~/.cache/gno-toolchains/mainnet-v1.8.1/gnokey"))

NETS = {"onyx": ("onyx-1", "https://rpc.onyx.testnets.gno.land:443"),
        "mainnet": ("gnoland-1", "https://rpc.gno.land:443"),
        # a local node: tools/dev/start.sh's devnet unless LOCAL_RPC says otherwise
        "local": (os.environ.get("LOCAL_CHAIN", "dev"), os.environ.get("LOCAL_RPC", "http://127.0.0.1:27157"))}
# Expected gas used, for the cost printed up front only (each call is simulated). Measured on
# a v1.8.1 chain with the launch catalog: CreateArtist 22-32M; an ImportTracks batch of 25
# 526M on average (685M at most) for curated tracks, 235M for pointers.
BATCH = 25                     # radio.maxImportBatch
GAS_ONE = 32000000             # one call (CreateArtist)
# What the launch catalog actually used on that chain (2026-12-15, 457 artists and 192 batches of
# curated and pointer tracks interleaved): 13.09 GNOT of fees for the artists, 83.51 for the
# batches (374.8M gas each on average), 96.6 in all. The expected cost below uses these averages.
USED_ONE = 23000000
USED_BATCH = 374800000


def gas_for(n):
    """Expected gas used by an ImportTracks batch of n tracks (curated, the dearer kind)."""
    return 33000000 + 26000000 * n


# The whole fee offered is charged, and a tx that runs out of gas pays it too: the gas asked is
# the simulated gas used (exact for the same state) + 10% + 2M against what other txs change in
# between (gnokey itself suggests +5%). The price margin only avoids a refusal (a fee under the
# block's gas price is refused before anything is charged; rerun then).
GAS_MARGIN = 1.1
GAS_FLOOR = 2000000
PRICE_MARGIN = 1.05            # over the live gas price
DEPOSIT_ONE = 2000000          # ugnot of storage deposit allowed for one call
# For a batch; only what is stored is charged. The first batch of a fresh chain locks the most: it
# opens every genre station it touches, and an interleaved batch touches nearly all of them (8.89 GNOT
# on the final realms, 2026-12-15; the next ones 1.0-5.0).
DEPOSIT_BATCH = 20000000


def costs(price, artists, groups):
    """Fees in ugnot for these artists and batches: (cap, expected). cap: every call asks the gas of the
    dearest batch it may be (gas_for) and pays it in full; expected: the measured average use (USED_*)."""
    cap = artists * fee(price, fit(GAS_ONE)) + sum(fee(price, fit(gas_for(len(g)))) for g in groups)
    expected = artists * fee(price, fit(USED_ONE)) + sum(fee(price, fit(USED_BATCH * len(g) // BATCH)) for g in groups)
    return cap, expected


def qeval(remote, expr):
    """The value of expr on chain, as gnokey's qeval prints it ("" on error)."""
    q = base64.b64encode(expr.encode()).decode()
    url = '%s/abci_query?path="vm/qeval"&data="%s"' % (remote, q)
    with urllib.request.urlopen(url.replace('"', "%22"), timeout=30) as r:
        res = json.load(r)["result"]["response"]["ResponseBase"]
    return "" if res.get("Error") else base64.b64decode(res.get("Data") or b"").decode()


@functools.lru_cache()
def block_gas(remote):
    """The block's maximum gas (consensus params), which gnokey also runs a simulation with."""
    with urllib.request.urlopen(remote + "/consensus_params", timeout=30) as r:
        g = int(json.load(r)["result"]["consensus_params"]["Block"]["MaxGas"])
    return g if g > 0 else 3000000000  # -1: no limit; tm2's default, more than any call here uses


def writer(remote, ns, role):
    """The realm that writes role's collections now, as the data realm names it ("" if it does not answer)."""
    m = re.search(r'"(gno\.land/r/[^"]+)"', qeval(remote, "gno.land/r/%s/data.Writer(%s)" % (ns, json.dumps(role))))
    return m.group(1) if m else ""


def chain_tracks(remote, catalog):
    """Every playable track on chain, as catalog.TracksJSON gives it, 100 at a time."""
    def page(off):
        out = qeval(remote, "%s.TracksJSON(%d, 100)" % (catalog, off))  # ("{…}" string)
        return json.loads(json.loads(out[1:out.rindex(" string)")]))
    first = page(0)
    tracks = first["tracks"]
    for off in range(100, first["total"], 100):
        tracks += page(off)["tracks"]
    return tracks


def gas_price(remote):
    """The chain's live gas price (auth/gasprice), in ugnot per gas unit."""
    url = '%s/abci_query?path="auth/gasprice"' % remote
    with urllib.request.urlopen(url.replace('"', "%22"), timeout=30) as r:
        res = json.loads(r.read().decode(), strict=False)["result"]["response"]["ResponseBase"]
    p = json.loads(base64.b64decode(res["Data"]))
    return first_int(p["price"]) / int(p["gas"])


def fee(price, gas):
    """The fee in ugnot to offer for gas at price, plus PRICE_MARGIN."""
    return int(gas * price * PRICE_MARGIN) + 1


def fit(used):
    """The gas to ask for a call that used this much in simulation."""
    return int(used * GAS_MARGIN) + GAS_FLOOR


def gas_used(out):
    """The GAS USED line of gnokey's output (0 when absent)."""
    for line in out.splitlines():
        if line.startswith("GAS USED:"):
            return first_int(line)
    return 0


def first_int(s):
    digits = "".join(ch if ch.isdigit() else " " for ch in s).split()
    return int(digits[0]) if digits else 0


def call(net, key, pkg, func, args, password, dry, price, est, deposit):
    """Simulates func, then sends it with fit(gas used); est is the gas --dry-run shows. It
    returns the gas used (0: the simulation or the transaction failed; True on a dry run)."""
    chain, remote = NETS[net]

    def cmd(gas, sim):
        c = [GNOKEY, "maketx", "call", "-pkgpath", pkg, "-func", func]
        for a in args:
            c += ["-args", str(a)]
        c += ["-gas-fee", "%dugnot" % fee(price, gas), "-gas-wanted", str(gas), "-max-deposit", "%dugnot" % deposit,
              "-chainid", chain, "-remote", remote, "-broadcast"]
        c += ["-simulate", "only"] if sim else []
        c += ["-insecure-password-stdin"] if password is not None else []
        return c + [key]

    if dry:
        print("  would run:", " ".join(cmd(fit(est), False)))
        return True
    stdin = (password + "\n") if password is not None else None
    # gnokey runs a simulation with the block's maximum gas, but reports it out of gas when it
    # used more than the gas signed: sign it with the block's maximum. Nothing is charged, but the
    # key must hold that fee (about 3 GNOT at 1ugnot/1000gas).
    sim = subprocess.run(cmd(block_gas(remote), True), input=stdin, stdout=subprocess.PIPE, text=True)
    used = gas_used(sim.stdout)
    if sim.returncode != 0 or used == 0:
        sys.stdout.write(sim.stdout)
        return 0
    r = subprocess.run(cmd(fit(used), False), input=stdin, stdout=subprocess.PIPE, text=True)
    sys.stdout.write(r.stdout)
    return gas_used(r.stdout) if r.returncode == 0 else 0


def guardian_check(net, remote, ns, dry):
    """Refuses to sign on mainnet while the data realm's guardian is empty or its owner: one key
    could then drain every promo budget after the 12 h delay, and the data realm refuses to take
    funds (catalog.FundPromo and the like panic). Elsewhere, and on a dry run, it warns."""
    d = "gno.land/r/%s/data" % ns
    owner, guardian = [(re.findall(r"g1[0-9a-z]+", qeval(remote, d + f)) + [""])[0] for f in (".Owner()", ".Guardian()")]
    if guardian and guardian != owner:
        return
    msg = ("the data realm's guardian (%s) is empty or its owner (%s): promos cannot be funded until it is "
           "handed to a second key (docs/DEPLOY.md, Moving the guardian: %s.GuardianOffer, then GuardianAccept "
           "from that key)" % (guardian or "none", owner or "none", d))
    if net == "mainnet" and not dry:
        sys.exit("refused: " + msg)
    print("WARNING: " + msg)


def done_file(batch_path, net, ns):
    """The file of tracks already imported on this network and namespace, next to the batch."""
    return os.path.join(os.path.dirname(os.path.abspath(batch_path)), "import_done.%s.%s.json" % (net, ns.replace("/", "_")))


FIELDS = ("title", "genre", "duration", "license", "credits", "audio", "audio_sha256", "cover", "cover_sha256", "source_url", "attribution")


def batch_arg(tracks, ids):
    """radio.ImportTracks' argument: a line per track, ImportTrack's 12 arguments tab-separated."""
    lines = []
    for t in tracks:
        row = [str(ids[t["artist_key"]])] + [str(t[f]) for f in FIELDS]
        if any("\t" in v or "\n" in v for v in row):
            sys.exit("a tab or newline in %r: fix the batch file" % (t["title"] or t["audio"]))
        lines.append("\t".join(row))
    return "\n".join(lines)


def interleave(tracks):
    """The import order: a genre station's rotation is its tracks in import order (radio's
    ingest appends each to its genre station), so each genre's artists are spread over it.
    An artist's k-th of n tracks goes at (k + phase) / n of its station, its phase the
    fractional part of (its first appearance x the golden ratio): with one phase for all,
    artists of the same size land on the same spots and leave a large artist alone between
    them. An artist's own tracks keep their order. No randomness: the same batches give the
    same order."""
    first, count = {}, {}
    for t in tracks:
        a = (int(t["genre"]), t["artist_key"])
        first.setdefault(a, len(first))
        count[a] = count.get(a, 0) + 1
    keyed, k = [], dict.fromkeys(first, 0)
    for t in tracks:
        a = (int(t["genre"]), t["artist_key"])
        keyed.append(((k[a] + first[a] * 0.6180339887498949 % 1) / count[a], a[0], first[a], k[a], t))
        k[a] += 1
    return [e[-1] for e in sorted(keyed, key=lambda e: e[:4])]


def artist_lookup(catalog, a):
    """The expression that finds an artist already on chain: an Audius or Jamendo
    pointer by its platform id (it has no name), a curated artist by name."""
    if a["kind"] in ("audius", "jamendo"):
        return "%s.ArtistByRef(%s)" % (catalog, json.dumps(a["source_url"]))
    return "%s.ArtistByName(%s)" % (catalog, json.dumps(a["name"]))


def main(argv):
    dry = "--dry-run" in argv
    once = "--password-once" in argv
    args = [a for a in argv if not a.startswith("--")]
    if len(args) < 3 or args[0] not in NETS:
        sys.exit(__doc__)
    net, key, ns = args[0], args[1], args[2].strip("/") + "/gnoradio"
    paths = args[3:] or [os.path.join(os.path.dirname(__file__), "..", "curate", f) for f in ("import_batch.json", "pointers_batch.json")]
    done_path = done_file(paths[0], net, ns)
    batch = {"artists": [], "tracks": []}
    for p in paths:
        b = json.load(open(p))
        batch["artists"] += b["artists"]
        batch["tracks"] += b["tracks"]
    done = json.load(open(done_path)) if os.path.exists(done_path) else {}
    remote = NETS[net][1]
    catalog, radio = writer(remote, ns, "catalog"), writer(remote, ns, "radio")
    if catalog and radio:
        on_chain = {t["audio"] for t in chain_tracks(remote, catalog)}
    elif dry:  # not deployed yet: the cost of the whole batch, at release v1's paths
        on_chain, catalog, radio = set(), "gno.land/r/%s/catalog/v1" % ns, "gno.land/r/%s/radio/v1" % ns
    else:
        sys.exit("gno.land/r/%s/data names no catalog or radio realm on %s: deploy first (deploy.sh)" % (ns, net))

    todo = interleave([t for t in batch["tracks"] if t["audio"] not in done and t["audio"] not in on_chain])
    groups = [todo[i:i + BATCH] for i in range(0, len(todo), BATCH)]
    print("%d artists, %d tracks to import (%d already done) in %d batches, on %s as %s" % (
        len(batch["artists"]), len(todo), len(batch["tracks"]) - len(todo), len(groups), net, ns))
    guardian_check(net, remote, ns, dry)
    price = gas_price(remote)
    one, full = fee(price, fit(GAS_ONE)), fee(price, fit(gas_for(BATCH)))
    cap, expected = costs(price, len(batch["artists"]), groups)
    print("cost: about %.1f GNOT of fees expected (the launch catalog paid 96.6), %.1f at most: the cap, if every"
          " call used the gas it may ask (%d artists at %.3f, full curated batches at %.3f GNOT; a pointer costs"
          " about half a curated track) + about %.0f GNOT of storage deposits" % (
              expected / 1e6, cap / 1e6, len(batch["artists"]), one / 1e6, full / 1e6,
              len(todo) * 0.1 + len(batch["artists"]) * 0.082))
    password = getpass.getpass("gnokey password for %s: " % key) if once and not dry else None

    ids = {}
    for a in batch["artists"]:
        find = artist_lookup(catalog, a)
        aid = first_int(qeval(remote, find))
        if aid == 0:
            print("artist:", a["name"] or a["source_url"])
            if not call(net, key, catalog, "CreateArtist", [a["kind"], a["name"], "", a["source_url"]], password, dry, price, GAS_ONE, DEPOSIT_ONE):
                sys.exit("CreateArtist failed for %r: fix it and run again" % (a["name"] or a["source_url"]))
            aid = 0 if dry else first_int(qeval(remote, find))
        ids[a["key"]] = aid

    for i, g in enumerate(groups, 1):
        print("batch %d/%d: %s ... %s" % (i, len(groups), g[0]["title"] or g[0]["audio"], g[-1]["title"] or g[-1]["audio"]))
        if not call(net, key, radio, "ImportTracks", [batch_arg(g, ids)], password, dry, price, gas_for(len(g)), DEPOSIT_BATCH):
            sys.exit("ImportTracks failed for batch %d: fix it and run again (done batches are skipped)" % i)
        if not dry:
            for t in g:
                done[t["audio"]] = True
            json.dump(done, open(done_path, "w"))
    print("dry run: nothing was signed" if dry else "done")


if __name__ == "__main__":
    main(sys.argv[1:])
