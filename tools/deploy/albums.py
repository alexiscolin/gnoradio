#!/usr/bin/env python3
"""Create the curated catalog's albums (tools/curate/albums_batch.json) with your gnokey key.

    tools/deploy/albums.py [--dry-run] [--password-once] [--first N] <onyx|mainnet|local> <gnokey key name> <namespace>

--first N creates only the next N albums (to check how they look before the rest).

As the catalog admin (who may edit an unclaimed artist): catalog.CreateAlbum for each
album whose tracks are not in an album yet. Tracks are found on chain by their audio
URL, artists by name, so a rerun skips what is done. Run it after import.py. Like
import.py, it simulates each call and sends it with the gas used plus a margin.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from importlib import import_module  # noqa: E402

imp = import_module("import")  # tools/deploy/import.py: qeval, gas price, gnokey call

GAS_BASE, GAS_TRACK = 35000000, 2000000  # expected gas used, for the cost shown: 40M on average on v1.8.1, 86M at most
DEPOSIT = 3000000  # ugnot: the album record and the tracks' album field


def main(argv):
    dry = "--dry-run" in argv
    once = "--password-once" in argv
    limit = int(argv[argv.index("--first") + 1]) if "--first" in argv else 0
    argv = [a for i, a in enumerate(argv) if not (i > 0 and argv[i - 1] == "--first")]
    args = [a for a in argv if not a.startswith("--")]
    if len(args) != 3 or args[0] not in imp.NETS:
        sys.exit(__doc__)
    net, key, ns = args[0], args[1], args[2].strip("/") + "/gnoradio"
    remote = imp.NETS[net][1]
    # The catalog release in force (v1, then v2 once a release took over), as the data realm names it.
    catalog = imp.writer(remote, ns, "catalog")
    if not catalog:
        sys.exit("gno.land/r/%s/data names no catalog realm on %s: deploy and import first" % (ns, net))
    albums = json.load(open(os.path.join(os.path.dirname(__file__), "..", "curate", "albums_batch.json")))["albums"]
    print("reading the catalog's tracks on %s..." % net)
    tracks = {t["audio"]: (t["id"], t["album"]) for t in imp.chain_tracks(remote, catalog)}
    todo, grow = [], []
    for a in albums:
        ids = [tracks.get(u, (0, 0)) for u in a["audios"]]
        held = {al for _, al in ids if al}
        if any(i == 0 for i, _ in ids):
            print("skip (a track is not on chain): %s · %s" % (a["artist"], a["title"]))
        elif not held:
            todo.append((a, [i for i, _ in ids]))
        elif len(held) == 1 and any(al == 0 for _, al in ids):  # made earlier, a part of it missing
            grow.append((a, held.pop(), [i for i, al in ids if al == 0]))
    done = sum(all(tracks.get(u, (0, 0))[1] for u in a["audios"]) for a in albums)  # every track in an album
    todo = todo[:limit] if limit else todo
    price = imp.gas_price(remote)
    cost = sum(imp.fee(price, imp.fit(GAS_BASE + GAS_TRACK * len(ids))) for _, ids in todo)
    print("%d albums to create (%d done already), at most %.1f GNOT of fees + about %.1f GNOT of deposits" % (
        len(todo), done, cost / 1e6, len(todo) * 0.031))
    imp.guardian_check(net, remote, ns, dry)
    password = imp.getpass.getpass("gnokey password for %s: " % key) if once and not dry else None
    for n, (a, ids) in enumerate(todo, 1):
        aid = imp.first_int(imp.qeval(remote, "%s.ArtistByName(%s)" % (catalog, json.dumps(a["artist"]))))
        if aid == 0:
            print("skip (artist not on chain): %s" % a["artist"])
            continue
        gas = GAS_BASE + GAS_TRACK * len(ids)
        print("album %d/%d: %s · %s (%d tracks)" % (n, len(todo), a["artist"], a["title"], len(ids)))
        if not imp.call(net, key, catalog, "CreateAlbum", [aid, a["title"], a["cover"], a["cover_sha256"], a["year"], ",".join(map(str, ids))],
                        password, dry, price, gas, DEPOSIT):
            sys.exit("CreateAlbum failed for %r: fix it and run again (done albums are skipped)" % a["title"])
    # Tracks of an album made before from fewer items (catalog.AddToAlbum: a release with it, not onyx's v1/v2).
    for a, album, ids in grow:
        gas = GAS_BASE + GAS_TRACK * len(ids)
        print("add %d tracks to album %d: %s · %s" % (len(ids), album, a["artist"], a["title"]))
        if not imp.call(net, key, catalog, "AddToAlbum", [album, ",".join(map(str, ids))], password, dry, price, gas, DEPOSIT):
            print("  AddToAlbum failed (a release without it?): skipped")
    print("dry run: nothing was signed" if dry else "done")


if __name__ == "__main__":
    main(sys.argv[1:])
