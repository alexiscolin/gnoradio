#!/usr/bin/env python3
"""start.sh stops what holds 27157 only when it is a gnodev or gnoland (no chain, no port touched):
python3 tools/dev/test_start.py"""
import os
import subprocess

sh = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "start.sh")).read()
fn = sh[sh.index("stop_devnet() {"):sh.index("\n}\n", sh.index("stop_devnet() {")) + 3]
for comm, killed in (("/Users/x/.cache/gno-toolchains/mainnet-v1.8.1/gnodev", True), ("gnoland", True), ("node", False), ("", None)):
    # lsof, ps, kill and sleep stubbed: lsof names pid 42 (none when comm is ""), ps its command.
    stubs = ("lsof() { [ -n '%s' ] && echo 42; }\nps() { echo '%s'; }\nkill() { echo killed $1; }\nsleep() { :; }\n" % (comm, comm))
    r = subprocess.run(["sh", "-c", "set -eu\n%s%s\nstop_devnet\necho end" % (stubs, fn)], capture_output=True, text=True)
    if killed is None:
        assert r.returncode == 0 and r.stdout == "end\n", r
    elif killed:
        assert r.returncode == 0 and r.stdout == "killed 42\nend\n", (comm, r)
    else:
        assert r.returncode == 1 and "killed" not in r.stdout and "not a gnodev" in r.stderr, (comm, r)
print("start.sh ok")
