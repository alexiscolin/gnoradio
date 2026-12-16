#!/bin/sh
# Deploy GnoRadio's packages to a public chain under your namespace, signed by
# your own gnokey key (this script never sees the key, gnokey asks for it).
#
#   tools/deploy/deploy.sh [--dry-run] [--resubmit] [--release v2] <onyx|mainnet|local> <gnokey key name> <namespace>
#
# e.g. tools/deploy/deploy.sh onyx mykey nym-alexiscolin000 puts them at
# gno.land/{p,r}/nym-alexiscolin000/gnoradio/..., next to gnogolf.
#
# Both chains park a submitted package ("inert") until an approver enables it,
# and enabling type-checks its imports, so the packages go one by one in
# dependency order (stage.py), each waiting to be "live" before the next. On
# onyx an automatic approver enables a good package in seconds; on mainnet a
# person does (docs/DEPLOY.md), so the wait can take days: stop with Ctrl-C and
# run the same command again later, it skips what is live and waits on what is
# parked. --resubmit sends a parked package again (after fixing it) instead of
# waiting. --dry-run checks and prints everything, signs nothing. --release v2
# deploys only the four rules realms of a new release, at that version: the
# rest is on chain already (docs/DEPLOY.md, Upgrading the rules later).
# local rehearses on a chain of this machine: LOCAL_RPC (default
# http://127.0.0.1:27157, tools/dev/start.sh's devnet), LOCAL_CHAIN (default dev).
#
# Whoever deploys becomes the data realm's owner and guardian and the admin of
# catalog, radio and tickets (docs/DEPLOY.md: hand the guardian role to a
# separate key before any public use; the script says so at the end until it
# is done).
set -eu
DRY= RESUBMIT= RELEASE=
while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) DRY=1 ;;
    --resubmit) RESUBMIT=1 ;;
    --release) RELEASE=$2; shift ;;
    *) break ;;
  esac
  shift
done
[ $# -eq 3 ] || { sed -n '2,27p' "$0"; exit 2; }
NET=$1 KEY=$2 NS=$3/gnoradio
case $NET in
  onyx) CHAIN=onyx-1 REMOTE=https://rpc.onyx.testnets.gno.land:443 WEB=https://onyx.testnets.gno.land POLL=5 TRIES=36 ;;
  mainnet) CHAIN=gnoland-1 REMOTE=https://rpc.gno.land:443 WEB=https://gno.land POLL=30 TRIES=0 ;;
  local) CHAIN=${LOCAL_CHAIN:-dev} REMOTE=${LOCAL_RPC:-http://127.0.0.1:27157} WEB=$REMOTE POLL=2 TRIES=30 ;;
  *) echo "network: onyx, mainnet or local" >&2; exit 2 ;;
esac
# Lint with the chain's release. Mainnet (and local) run gno v1.8.1, the
# default toolchain; onyx runs v1.9.0-rc.2, which refuses code v1.8.1 lints
# clean (gno #6208): onyx needs GNO_TOOLCHAIN=<a folder with that release's gno,
# gnokey and gnohome> or GNO=<its gno>, and is refused without either.
if [ "$NET" = onyx ] && [ -z "${GNO_TOOLCHAIN:-}${GNO:-}" ]; then
  echo "onyx runs gno v1.9.0-rc.2: set GNO_TOOLCHAIN=<its toolchain folder> or GNO=<its gno> (docs/DEPLOY.md)" >&2
  exit 2
fi
TC=${GNO_TOOLCHAIN:-$HOME/.cache/gno-toolchains/mainnet-v1.8.1}
GNO=${GNO:-$TC/gno}
# Lint's module cache only: gnokey keeps reading your own GNOHOME, where your
# keys are.
LINTHOME=${LINTHOME:-$TC/gnohome}
# Sign with gnokey from the same release: since v1.8.1 the chains refuse a
# transaction a gnokey older than v1.7.1 encodes ("non-canonical encoding").
# Built once from the release's source next to gno.
GNOKEY=${GNOKEY:-$TC/gnokey}
GNOROOT_SRC=${GNOROOT_SRC:-$TC/gnoroot}
if [ ! -x "$GNOKEY" ]; then
  [ -f "$GNOROOT_SRC/gno.land/cmd/gnokey/main.go" ] ||
    { echo "no $GNOKEY and no gno v1.8.1 source in $GNOROOT_SRC to build it" >&2; exit 1; }
  echo "building $GNOKEY (gno v1.8.1)"
  go -C "$GNOROOT_SRC" build -o "$GNOKEY" ./gno.land/cmd/gnokey
fi
# Gas per submission: catalog/v1, the largest, used 171.8M on a v1.8.1 chain that parks
# packages (inert). Where a submission runs at once (permissionless, e.g. gnodev), safe/v0
# needs about 330M: GAS=400000000.
GAS=${GAS:-300000000}
FEE=$((GAS / 1000)) # ugnot: GAS at 1ugnot/1000gas, charged in full
CAP=100000000 # ugnot, the most one package's storage deposit may take (vm default_deposit)
OUT=build/$NET
cd "$(dirname "$0")/../.."

DIRS=$(python3 tools/deploy/stage.py "$NS" "$OUT" $RELEASE)
# live | inert (parked) | absent, read straight from the node (no key needed)
status() {
  curl -s -m 20 "$REMOTE/abci_query?path=%22vm/qpkgmeta_json%22&data=$(printf %s "$1" | base64 | tr -d '\n')" |
    python3 -c 'import sys,json,base64; print(json.loads(base64.b64decode(json.load(sys.stdin)["result"]["response"]["ResponseBase"]["Data"] or "e30=") or "{}").get("status", ""))' 2>/dev/null || true
}
# qeval prints the value of a read on chain, as gnokey's qeval does ("" on error).
qeval() {
  curl -s -m 20 "$REMOTE/abci_query?path=%22vm/qeval%22&data=$(printf %s "$1" | base64 | tr -d '\n')" |
    python3 -c 'import sys,json,base64; print(base64.b64decode(json.load(sys.stdin)["result"]["response"]["ResponseBase"]["Data"] or "").decode())' 2>/dev/null || true
}
# guardian_check warns while the data realm's guardian is empty or its owner:
# one key then holds both roles, and a leak of it drains every promo budget
# after the 12 h delay (docs/DEPLOY.md, Why a guardian). Until then the data
# realm takes no funds: catalog.FundPromo and the like panic.
guardian_check() {
  d=gno.land/r/$NS/data
  o=$(qeval "$d.Owner()" | grep -o 'g1[0-9a-z]*' || true) g=$(qeval "$d.Guardian()" | grep -o 'g1[0-9a-z]*' || true)
  [ -n "$g" ] && [ "$g" != "$o" ] && return
  echo "WARNING: the data realm's guardian (${g:-none}) is empty or its owner (${o:-none}): promos cannot be"
  echo "  funded until it is handed to a second key kept apart (docs/DEPLOY.md, Moving the guardian):"
  echo "  gnokey maketx call -pkgpath $d -func GuardianOffer -args <second address> -gas-fee 10000ugnot -gas-wanted 10000000 -chainid $CHAIN -remote $REMOTE -broadcast $KEY"
  echo "  then, signed by the second key: -func GuardianAccept"
}
# cooldown_check refuses a release whose radio (staged at $1) changes the pick cooldown of the
# radio in force: onyx's radio/v2 lets a listener pick every 30 minutes, and a release built from
# main (an hour) would undo it (docs/DEPLOY.md, Updating onyx). COOLDOWN_CHANGE=1 when meant.
cooldown_check() {
  w=$(qeval "gno.land/r/$NS/data.Writer(\"radio\")" | grep -o 'gno\.land/[^"]*' || true)
  live=$(qeval "$w.PickRules()" | head -n 1 | grep -o '[0-9][0-9]*' | head -n 1 || true)
  staged=$(sed -n 's/^[[:space:]]*queueCooldown[[:space:]]*=[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$1")
  if [ -z "$w" ] || [ -z "$live" ] || [ "$live" = "$staged" ] || [ -n "${COOLDOWN_CHANGE:-}" ]; then return 0; fi
  echo "$w lets a listener pick every $live s, this release every ${staged:-?} s: nothing submitted." >&2
  echo "  Build it from the tree that matches the chain (docs/DEPLOY.md, Updating onyx), or COOLDOWN_CHANGE=1." >&2
  exit 1
}
# status_sure retries a read that failed (no answer, bad JSON): only an explicit
# answer from the node decides whether to submit.
status_sure() {
  for _ in 1 2 3 4 5; do
    st=$(status "$1")
    [ -n "$st" ] && { echo "$st"; return; }
    sleep 3
  done
  echo "cannot read the status of $1 from $REMOTE: nothing submitted, try again later" >&2
  exit 1
}
submit() {
  set -- "$GNOKEY" maketx addpkg -pkgdir "$1" -pkgpath "$2" -gas-fee "${FEE}ugnot" -gas-wanted "$GAS" \
    -max-deposit "${CAP}ugnot" -chainid "$CHAIN" -remote "$REMOTE" -broadcast "$KEY"
  if [ -n "$DRY" ]; then echo "  would run: $*"; else "$@"; fi
}

# Packages go live in order, so a live last one means this release is all on
# chain: changing the rules then takes a new release, not a rerun.
last=$(echo "$DIRS" | tail -n 1)
if [ -z "$RELEASE" ] && [ "$(status_sure "gno.land/${last#"$OUT"/}")" = live ]; then
  echo "live already on $CHAIN: every package of $NS. To change the rules, deploy a new release: --release v<N> (docs/DEPLOY.md, Updating onyx)"
  guardian_check
  exit 0
fi
if [ -n "$RELEASE" ]; then cooldown_check "$OUT/r/$NS/radio/$RELEASE/radio.gno"; fi
touch "$OUT/gnowork.toml" # the staged packages resolve each other locally
echo "lint ($GNO)"
(cd "$OUT" && GNOHOME=$LINTHOME "$GNO" lint ./...) || { echo "lint failed: nothing submitted" >&2; exit 1; }

n=$(echo "$DIRS" | wc -l | tr -d ' ')
bytes=$(cat $(for d in $DIRS; do echo "$d"/*.gno; done) | wc -c | tr -d ' ')
echo "$n packages, $bytes bytes of source, to $CHAIN as $NS"
echo "fees: $((n * FEE / 1000000)).$((n * FEE % 1000000 / 100000)) GNOT at most ($FEE ugnot each)"
echo "storage deposit: 100 ugnot per stored byte, charged when a package is enabled;"
# Measured on a v1.8.1 local chain with mainnet's parameters, 2026-12-16 (docs/DEPLOY.md, Costs).
if [ -n "$RELEASE" ]; then echo "  about 57 GNOT for the four rules realms (56.8 measured, 2026-12-16; no p/, no data)."
else echo "  about 135 GNOT for this release (135.3 measured, 2026-12-16; safe/v0's word list alone 30)."; fi
echo "  Each submission allows up to $((CAP / 1000000)) GNOT; only what is stored is taken."

for dir in $DIRS; do
  path=gno.land/${dir#"$OUT"/}
  st=$(status_sure "$path")
  case $st in
    live) echo "live already: $path"; continue ;;
    inert) if [ -n "$RESUBMIT" ]; then echo "resubmitting $path"; submit "$dir" "$path"; else echo "parked already: $path"; fi ;;
    absent) echo "submitting $path"; submit "$dir" "$path" ;;
    *) echo "unexpected status '$st' for $path: nothing submitted" >&2; exit 1 ;;
  esac
  [ -n "$DRY" ] && continue
  tries=0
  until [ "$(status "$path")" = live ]; do
    tries=$((tries + 1))
    if [ "$TRIES" -gt 0 ] && [ "$tries" -gt "$TRIES" ]; then
      echo "still not live after $((TRIES * POLL / 60)) minutes: $path. A package that fails its checks stays parked." >&2
      echo "  fix it, then run again with --resubmit" >&2
      exit 1
    fi
    if [ $((tries % 20)) -eq 1 ]; then
      echo "  parked, waiting for an approver to enable $path (Ctrl-C and rerun later is fine)"
      echo "  check: gnokey query vm/qpkgmeta_json -data $path -remote $REMOTE"
      echo "  queue: gnokey query 'vm/qinertpaths?limit=100' -data gno.land/ -remote $REMOTE"
    fi
    sleep "$POLL"
  done
  echo "live: $path"
done
[ -n "$DRY" ] && echo "dry run: nothing was signed" && exit 0
guardian_check
if [ -n "$RELEASE" ]; then
  echo "done. Now, as owner, propose them (each takes over once all are Ready, after the data realm's delay):"
  for r in catalog radio tickets home; do
    echo "  gnokey maketx call -pkgpath gno.land/r/$NS/data -func Propose -args $r -args gno.land/r/$NS/$r/$RELEASE -gas-fee 30000ugnot -gas-wanted 20000000 -chainid $CHAIN -remote $REMOTE -broadcast $KEY"
  done
else echo "done: $WEB/r/$NS/home/v1"; fi
