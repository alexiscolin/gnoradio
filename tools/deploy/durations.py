#!/usr/bin/env python3
"""Correct on chain the durations tools/curate/check_playable.py --fix corrected in the batches.

    tools/deploy/durations.py [--dry-run] [--password-once] <onyx|mainnet|local> <gnokey key name> <namespace>
    tools/deploy/durations.py --selftest

Reads every playable track (catalog TracksJSON, read-only) and, for each one whose audio is in
tools/curate/{import,pointers}_batch.json with another duration, calls radio.EditTrack with the
batch's duration and the track's own other details, as import.py signs (simulated first, then
sent; --dry-run prints the commands and signs nothing). EditTrack re-times the track's station
slots in the same transaction, the song on air keeping its place. Only the catalog admin may
edit, and only tracks of an unclaimed artist: a claimed artist's tracks are listed for their
owner. Rerun it until it finds nothing: what is already right is skipped.
"""
import getpass
import importlib.util
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("imp", os.path.join(HERE, "import.py"))
imp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(imp)

GAS_EDIT = 60000000  # for the cost printed up front only (each call is simulated)


def secs(clock):
    m, s = clock.split(":")
    return int(m) * 60 + int(s)


def plan(tracks, want):
    """(edits, claimed): the tracks whose duration differs from want (audio → "m:ss"), as EditTrack's
    arguments, and those of a claimed artist, which only their owner may edit."""
    edits, claimed = [], []
    for t in tracks:
        d = want.get(t["audio"])
        if d is None or secs(d) == t["duration"]:
            continue
        if t["claimed"]:
            claimed.append((t["id"], t["duration"], d))
            continue
        edits.append([t["id"], t["title"], t["genre"], d, t["credits"], t["audio"], t["audioSha256"], t["cover"], t["coverSha256"]])
    return edits, claimed


def selftest():
    tracks = [
        {"id": 954, "title": "The Time To Run", "genre": 16, "duration": 179, "credits": "", "audio": "https://archive.org/download/x/7.mp3",
         "audioSha256": "ab", "cover": "", "coverSha256": "", "claimed": False},
        {"id": 955, "title": "", "genre": 3, "duration": 262, "credits": "", "audio": "jamendo:1", "audioSha256": "", "cover": "",
         "coverSha256": "", "claimed": True},
        {"id": 956, "title": "Right", "genre": 3, "duration": 194, "credits": "", "audio": "https://a/r.mp3", "audioSha256": "cd",
         "cover": "", "coverSha256": "", "claimed": False},
        {"id": 957, "title": "Not in the batches", "genre": 3, "duration": 100, "credits": "", "audio": "ipfs://x", "audioSha256": "",
         "cover": "", "coverSha256": "", "claimed": False},
    ]
    edits, claimed = plan(tracks, {"https://archive.org/download/x/7.mp3": "2:24", "jamendo:1": "4:12", "https://a/r.mp3": "3:14"})
    assert edits == [[954, "The Time To Run", 16, "2:24", "", "https://archive.org/download/x/7.mp3", "ab", "", ""]], edits
    assert claimed == [(955, 262, "4:12")], claimed
    print("ok")


def main(argv):
    if argv[:1] == ["--selftest"]:
        return selftest()
    dry, once = "--dry-run" in argv, "--password-once" in argv
    args = [a for a in argv if not a.startswith("--")]
    if len(args) < 3 or args[0] not in imp.NETS:
        sys.exit(__doc__)
    net, key, ns = args[0], args[1], args[2].strip("/") + "/gnoradio"
    remote = imp.NETS[net][1]
    catalog, radio = imp.writer(remote, ns, "catalog"), imp.writer(remote, ns, "radio")
    if not (catalog and radio):
        sys.exit("gno.land/r/%s/data names no catalog or radio realm on %s" % (ns, net))
    want = {}
    for f in ("import_batch.json", "pointers_batch.json"):
        for t in json.load(open(os.path.join(HERE, "..", "curate", f), encoding="utf-8"))["tracks"]:
            want[t["audio"]] = t["duration"]
    tracks = imp.chain_tracks(remote, catalog)
    edits, claimed = plan(tracks, want)
    for tid, old, new in claimed:
        print("claimed artist, its owner edits it: track %d listed %ds, its file %s" % (tid, old, new))
    price = imp.gas_price(remote)
    print("%d of %d tracks to correct on %s with %s (read from %s): about %.1f GNOT of fees at most" % (
        len(edits), len(tracks), net, radio, catalog, len(edits) * imp.fee(price, imp.fit(GAS_EDIT)) / 1e6))
    password = getpass.getpass("gnokey password for %s: " % key) if once and not dry and edits else None
    for e in edits:
        old = next(t["duration"] for t in tracks if t["id"] == e[0])
        print("track %d: %d:%02d -> %s" % (e[0], old // 60, old % 60, e[3]))
        if not imp.call(net, key, radio, "EditTrack", e, password, dry, price, GAS_EDIT, imp.DEPOSIT_ONE):
            sys.exit("EditTrack failed for track %d: fix it and run again (done tracks are skipped)" % e[0])
    print("dry run: nothing was signed" if dry else "done")


if __name__ == "__main__":
    main(sys.argv[1:])
