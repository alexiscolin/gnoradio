#!/usr/bin/env python3
"""Self-check for import.py's parsing (no chain, no key): python3 tools/deploy/test_import.py"""
import collections
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import types
from contextlib import redirect_stdout

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import importlib.util

spec = importlib.util.spec_from_file_location("imp", os.path.join(os.path.dirname(os.path.abspath(__file__)), "import.py"))
imp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(imp)

# The cost printed up front: the launch catalog (457 artists, 4,788 tracks in 192 batches, 1 ugnot per
# 1,000 gas) paid 96.6 GNOT of fees on a v1.8.1 chain (2026-12-15); the cap is what it may cost at most.
cap, expected = imp.costs(0.001, 457, [[None] * 25] * 191 + [[None] * 13])
assert 90e6 < expected < 103e6, expected
assert abs(cap / 1e6 - 169.4) < 0.5, cap
assert imp.first_int("(42 int)\n") == 42
assert imp.first_int("(0 int)") == 0
assert imp.first_int("") == 0
out = io.StringIO()
with redirect_stdout(out):
    assert imp.call("mainnet", "k", "gno.land/r/x/gnoradio/radio/v1", "ImportTrack", [3, "A b"], None, True, 0.001, 50000000, 2000000)
line = out.getvalue()
assert "-chainid gnoland-1" in line and "-args 3 -args A b" in line and line.rstrip().endswith("-broadcast k"), line
assert "-gas-wanted 57000000 " in line and "-gas-fee 59851ugnot " in line, line  # fit(50M) at the price + 5%
# One done-file per network and namespace: a mainnet run must not skip what onyx already imported.
a = imp.done_file("/b/batch.json", "onyx", "alice/gnoradio")
assert os.path.basename(a) == "import_done.onyx.alice_gnoradio.json", a
assert a != imp.done_file("/b/batch.json", "mainnet", "alice/gnoradio")
assert a != imp.done_file("/b/batch.json", "onyx", "bob/gnoradio")
# A batch is a line per track, ImportTrack's 12 arguments tab-separated, in ImportTrack's order.
t = {"artist_key": "a", "title": "T", "genre": 3, "duration": "1:00", "license": "CC0-1.0", "credits": "",
     "audio": "ipfs://x", "audio_sha256": "", "cover": "", "cover_sha256": "", "source_url": "https://s", "attribution": "By"}
arg = imp.batch_arg([t, dict(t, title="U")], {"a": 7})
assert arg == "7\tT\t3\t1:00\tCC0-1.0\t\tipfs://x\t\t\t\thttps://s\tBy\n7\tU\t3\t1:00\tCC0-1.0\t\tipfs://x\t\t\t\thttps://s\tBy", arg
assert all(len(l.split("\t")) == 12 for l in arg.split("\n"))
# The gas asked is what the simulation used plus the margin: the whole fee is charged.
assert imp.fit(530000000) == 585000000 and imp.fit(685000000) < 3000000000  # under the block max
assert imp.fee(0.001, imp.fit(530000000)) == 614251
assert imp.gas_used("OK!\nGAS WANTED: 3000000000\nGAS USED:   235012345\nHEIGHT: 9\n") == 235012345
assert imp.gas_used("ERROR") == 0
print("ok")

# Pointers have no name: an Audius or Jamendo artist is found by its platform id.
assert imp.artist_lookup("gno.land/r/x/catalog/v1", {"kind": "jamendo", "name": "", "source_url": "jamendo-artist:7"}) == 'gno.land/r/x/catalog/v1.ArtistByRef("jamendo-artist:7")'
assert imp.artist_lookup("gno.land/r/x/catalog/v1", {"kind": "curated", "name": "Komiku", "source_url": ""}) == 'gno.land/r/x/catalog/v1.ArtistByName("Komiku")'

# On mainnet the catalog tools refuse to sign while the data realm's guardian is empty or its owner
# (the data realm then takes no funds: catalog.FundPromo panics); a dry run (the cost) only warns.
for g in ("", "g1own"):
    imp.qeval = lambda remote, e, g=g: '("g1own" .uverse.address)' if "Owner" in e else '("%s" .uverse.address)' % g
    try:
        imp.guardian_check("mainnet", "r", "x/gnoradio", False)
        raise AssertionError("not refused")
    except SystemExit as e:
        assert "refused" in str(e) and "promos cannot be funded" in str(e), e
    for net, dry in (("onyx", False), ("mainnet", True)):
        with redirect_stdout(io.StringIO()) as out:
            imp.guardian_check(net, "r", "x/gnoradio", dry)  # a warning only
        assert "WARNING" in out.getvalue()
imp.qeval = lambda remote, e: '("g1own" .uverse.address)' if "Owner" in e else '("g1guard" .uverse.address)'
imp.guardian_check("mainnet", "r", "x/gnoradio", False)
# deploy.sh warns the same, and lives on under set -e when there is no guardian.
sh = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "deploy.sh")).read()
fn = sh[sh.index("guardian_check() {"):sh.index("\n}\n", sh.index("guardian_check() {")) + 3]
for g, warn in (("", True), ("g1own", True), ("g1guard", False)):
    stub = "qeval() { case $1 in *Owner*) echo '(\"g1own\" .uverse.address)' ;; *) echo '(\"%s\" .uverse.address)' ;; esac; }" % g
    out = subprocess.run(["sh", "-c", "set -eu\nNS=x CHAIN=c REMOTE=r KEY=k\n%s\n%s\nguardian_check\necho end" % (stub, fn)],
                         capture_output=True, text=True).stdout
    assert out.endswith("end\n") and ("promos cannot be" in out) == warn, (g, out)
print("guardian ok")

# E17: a release keeps the pick cooldown of the radio in force (onyx's radio/v2: 1800 s), unless told.
fn = sh[sh.index("cooldown_check() {"):sh.index("\n}\n", sh.index("cooldown_check() {")) + 3]
with tempfile.TemporaryDirectory() as tmp:
    radio = os.path.join(tmp, "radio.gno")
    for staged, live, extra, ok in ((3600, 1800, "", False), (1800, 1800, "", True), (3600, 1800, "COOLDOWN_CHANGE=1", True), (3600, "", "", True)):
        with open(radio, "w") as f:
            f.write("const (\n\tqueueCooldown   = %d          // a listener\n)\n" % staged)
        stub = "qeval() { case $1 in *Writer*) echo '(\"gno.land/r/x/gnoradio/radio/v2\" string)' ;; *PickRules*) [ -n '%s' ] && printf '(%s int64)\\n(10800 int64)\\n' ;; esac; }" % (live, live)
        r = subprocess.run(["sh", "-c", "set -eu\nNS=x/gnoradio %s\n%s\n%s\ncooldown_check %s\necho end" % (extra, stub, fn, radio)],
                           capture_output=True, text=True)
        assert (r.returncode == 0 and r.stdout.endswith("end\n")) == ok, (staged, live, extra, r.stdout, r.stderr)
        assert ok or "pick every 1800 s, this release every 3600 s" in r.stderr, r.stderr
print("cooldown ok")

# deploy.sh on a chain where the release is all live says to deploy a new one, in one line, and
# lints and submits nothing; with the last package absent it deploys as before. A fake curl
# answers every read with the status asked for.
with tempfile.TemporaryDirectory() as tmp:
    with open(os.path.join(tmp, "curl"), "w") as f:
        f.write("""#!/bin/sh\nprintf '{"result":{"response":{"ResponseBase":{"Data":"%s"}}}}' "$(printf '{"status":"%s"}' "$ST" | base64)"\n""")
    os.chmod(os.path.join(tmp, "curl"), 0o755)
    for st, args, want, never in (("live", [], "deploy a new release: --release v<N>", "lint ("),
                                  ("absent", ["--dry-run"], "would run:", "live already")):
        env = dict(os.environ, PATH=tmp + os.pathsep + os.environ["PATH"], ST=st, GNO="/usr/bin/true", GNOKEY="/usr/bin/false")
        r = subprocess.run(["sh", os.path.join(os.path.dirname(os.path.abspath(__file__)), "deploy.sh")] + args + ["local", "k", "x"],
                           capture_output=True, text=True, env=env)
        assert r.returncode == 0 and want in r.stdout and never not in r.stdout, (st, r.stdout, r.stderr)
        assert st != "live" or r.stdout.count("live already") == 1, r.stdout
print("deploy all-live ok")

# A fake chain for the whole tools: qeval answers their reads, gnokey lands their calls. The first
# ImportTracks and CreateAlbum land, then exit 1, as gnokey does when the RPC times out after the block.
chain = {"artists": {}, "tracks": [], "sims": [], "lost": {"ImportTracks", "CreateAlbum"}}


def qeval(remote, e):
    if ".Writer(" in e:
        return '("gno.land/r/x/gnoradio/%s/v2" string)' % json.loads(e[e.index("(") + 1:-1])
    if e.endswith((".Owner()", ".Guardian()")):
        return '("g1%s" .uverse.address)' % e[-9:-2].strip(".").lower()
    m = re.search(r"/catalog/v2\.TracksJSON\((\d+), 100\)$", e)
    if m:
        page = {"total": len(chain["tracks"]), "tracks": chain["tracks"][int(m.group(1)):int(m.group(1)) + 100]}
        return "(%s string)" % json.dumps(json.dumps(page))
    m = re.search(r"/catalog/v2\.ArtistBy(?:Name|Ref)\((.*)\)$", e)
    return "(%d int)" % chain["artists"].get(json.loads(m.group(1)), 0)


def gnokey(cmd, input=None, stdout=None, text=None):
    args = [cmd[i + 1] for i, a in enumerate(cmd) if a == "-args"]
    f, pkg = cmd[cmd.index("-func") + 1], cmd[cmd.index("-pkgpath") + 1]
    assert pkg.endswith("/v2"), pkg  # the realms data.Writer names
    if "-simulate" in cmd:
        chain["sims"].append(int(cmd[cmd.index("-gas-wanted") + 1]))
        return subprocess.CompletedProcess(cmd, 0, "OK!\nGAS USED: 5000000\n")
    if f == "CreateArtist":
        chain["artists"][args[1]] = len(chain["artists"]) + 1
    elif f == "ImportTracks":
        for line in args[0].split("\n"):
            chain["tracks"].append({"id": len(chain["tracks"]) + 1, "audio": line.split("\t")[6], "album": 0})
    elif f == "CreateAlbum":
        for t in chain["tracks"]:
            t["album"] = 1 if str(t["id"]) in args[5].split(",") else t["album"]
    if f in chain["lost"]:
        chain["lost"].remove(f)
        return subprocess.CompletedProcess(cmd, 1, "Error: timed out waiting for tx to be included in a block\n")
    return subprocess.CompletedProcess(cmd, 0, "OK!\nGAS USED: 5000000\n")


import albums  # noqa: E402  (its own instance of import.py)
for m in (imp, albums.imp):
    m.qeval, m.gas_price, m.block_gas = qeval, lambda remote: 0.001, lambda remote: 3000000000
    m.subprocess = types.SimpleNamespace(run=gnokey, PIPE=subprocess.PIPE)
tracks = [dict(t, title="T%d" % i, audio="https://a/%d.mp3" % i) for i in range(30)]
with tempfile.TemporaryDirectory() as d, redirect_stdout(io.StringIO()):
    p = os.path.join(d, "batch.json")
    json.dump({"artists": [{"key": "a", "kind": "curated", "name": "A", "source_url": ""}], "tracks": tracks}, open(p, "w"))
    try:
        imp.main(["local", "k", "x", p])
        raise AssertionError("the failure went unnoticed")
    except SystemExit:
        pass
    imp.main(["local", "k", "x", p])  # the rerun: the first batch landed, gnokey said it failed
    os.remove(imp.done_file(p, "local", "x/gnoradio"))
    imp.main(["local", "k", "x", p])  # without the done-file: the chain alone
n = collections.Counter(t["audio"] for t in chain["tracks"])
assert len(n) == 30 and set(n.values()) == {1}, n
assert list(chain["artists"]) == ["A"]
# The simulation is signed with the block's maximum gas: gnokey reports out of gas past the gas signed.
assert chain["sims"] and set(chain["sims"]) == {3000000000}, chain["sims"]
print("rerun ok")

# albums.py: an album with a track not on chain is skipped, not done; a CreateAlbum that landed
# while gnokey said it failed is not made twice.
albums.open = lambda *a, **k: io.StringIO(json.dumps({"albums": [
    {"artist": "A", "title": "One", "cover": "", "cover_sha256": "", "year": 2020, "audios": ["https://a/0.mp3", "https://a/1.mp3"]},
    {"artist": "A", "title": "Two", "cover": "", "cover_sha256": "", "year": 2020, "audios": ["https://a/2.mp3", "https://a/99.mp3"]}]}))
for want in ("1 albums to create (0 done already)", "0 albums to create (1 done already)"):
    with redirect_stdout(io.StringIO()) as out:
        try:
            albums.main(["local", "k", "x"])
        except SystemExit:
            pass
    assert want in out.getvalue(), out.getvalue()
assert [t["album"] for t in chain["tracks"][:3]] == [1, 1, 0]
print("albums ok")

# A genre station plays its tracks in import order: import.py spreads each genre's artists over it,
# every batch in one run (on onyx, imported in file order, one artist played 3.6 h in a row).
def longest(order, genre):
    run = best = 0
    for i, t in enumerate(t for t in order if t["genre"] == genre):
        run = run + 1 if i and t["artist_key"] == prev else 1
        best, prev = max(best, run), t["artist_key"]
    return best


mk = lambda a, g, n: [{"artist_key": a, "genre": g, "audio": "%s%d" % (a, i)} for i in range(n)]
src = mk("A", 3, 12) + mk("B", 3, 4) + mk("C", 3, 4) + mk("D", 3, 4) + mk("E", 5, 3) + mk("F", 5, 3)
out = imp.interleave(src)
assert sorted(t["audio"] for t in out) == sorted(t["audio"] for t in src)
assert out == imp.interleave(list(src)) and [t["audio"] for t in out] == [t["audio"] for t in imp.interleave(src)]
assert longest(src, 3) == 12 and longest(out, 3) <= 2 and longest(out, 5) == 1, (longest(out, 3), longest(out, 5))
for a in "ABCDEF":  # an artist's own tracks keep their order
    assert [t["audio"] for t in out if t["artist_key"] == a] == [t["audio"] for t in src if t["artist_key"] == a]
# import.py takes every batch at once and imports them interleaved: the curated artist and the pointer
# artist alternate on the station instead of following each other's whole batch.
chain["tracks"], chain["artists"] = [], {}
with tempfile.TemporaryDirectory() as d, redirect_stdout(io.StringIO()):
    files = []
    for name, a, kind in (("c.json", "cur", "curated"), ("p.json", "jamendo-artist:1", "jamendo")):
        files.append(os.path.join(d, name))
        json.dump({"artists": [{"key": a, "kind": kind, "name": "N" if kind == "curated" else "", "source_url": a}],
                   "tracks": [dict(t, artist_key=a, genre=3, audio="https://%s/%d.mp3" % (name, i)) for i in range(6)]},
                  open(files[-1], "w"))
    imp.main(["local", "k", "x"] + files)
hosts = [t["audio"].split("/")[2] for t in chain["tracks"]]
assert len(hosts) == 12 and all(hosts[i] != hosts[i + 1] for i in range(11)), hosts
print("interleave ok")
