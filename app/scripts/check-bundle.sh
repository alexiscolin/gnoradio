#!/bin/sh
# check-bundle builds the site with a unique marker in every variable, then scans the output: the public
# VITE_* values must be there (else the check proves nothing), no function secret and no other VITE_* may.
# A VITE_* name reaches the page only if code reads it (src/lib/realms.ts says why: never import.meta.env
# whole); a secret given a VITE_ prefix by mistake, or read whole, shows up here as its marker.
# It also proves a mainnet build carries no concert or ticket screen (concerts are off there).
#
#   npm run check:bundle                       # onyx, into a temporary folder
#   sh scripts/check-bundle.sh mainnet /tmp/x  # a network (onyx or mainnet) and the output folder
#
# The build is for this check only: its namespace and endpoints are markers, never deploy it.
set -eu
cd "$(dirname "$0")/.."
net=${1:-onyx}
out=${2:-$(mktemp -d)/dist}
# Public, read by the page (src/lib/gno.ts, realms.ts, analytics.ts) or written next to it (vite.config.ts).
# VITE_NETWORK names the preset, so it stays a network; its four overrides carry markers.
PUBLIC="MKNS0001 phc_MKPH0002 mksite0003 MKRV0004 7770000005 mkrpc0006 MKCHAIN0007 mkwallet0008 mkgnoweb0009"
export VITE_NETWORK="$net" VITE_GNORADIO_NS=MKNS0001 VITE_POSTHOG_KEY=phc_MKPH0002 VITE_SITE_URL=https://mksite0003.example \
  VITE_RULES_VERSION=vMKRV0004 VITE_RULES_FROM=7770000005 VITE_RPC=https://mkrpc0006.example VITE_CHAIN_ID=MKCHAIN0007 \
  VITE_WALLET_RPC=https://mkwallet0008.example VITE_GNOWEB=https://mkgnoweb0009.example
# The functions' keys under a VITE_ prefix (a mistake Vite would ship if anything read import.meta.env whole).
export VITE_BOT_SIGNING_KEY=MKLEAK0010 VITE_OPENAI_API_KEY=MKLEAK0011 VITE_AUDIUS_API_KEY=MKLEAK0012 VITE_JAMENDO_CLIENT_ID=MKLEAK0013
# The functions' own (netlify/): never in the page.
export BOT_SIGNING_KEY=MKSEC0014 OPENAI_API_KEY=MKSEC0015 AUDIUS_API_KEY=MKSEC0016 JAMENDO_CLIENT_ID=MKSEC0017 BOT_RPC=https://mksec0018.example
if [ "${CHECK_ONLY:-}" = "" ]; then
  npx vite build --outDir "$out" --emptyOutDir >"$out.log" 2>&1 || { echo "build failed: $out.log"; exit 1; }
fi
fail=0
leaks=$(grep -rhoiE 'mk(leak|sec)[0-9]{4}' "$out" | sort | uniq -c || true)
if [ -n "$leaks" ]; then echo "LEAK in $out:"; echo "$leaks"; fail=1; fi
for m in $PUBLIC; do grep -rqF "$m" "$out" || { echo "missing public value $m in $out (the markers did not reach the build?)"; fail=1; }; done
# Concerts are off on mainnet (src/lib/network.ts concertsOn): its bundle holds none of these ticket-only
# strings (realm functions, screens), and the onyx bundle must hold every one, so their absence proves something.
TICKETS="BuyTicket TransferTicket CheckIn CancelEvent EventsJSON TicketsOfJSON Door_code Admit_one Check_in Show_at_the_door Give_ticket Announce_a_concert Search_concerts"
for t in $TICKETS; do
  s=$(echo "$t" | tr _ ' ')
  if grep -rqF "$s" "$out"; then [ "$net" = mainnet ] && { echo "ticket UI in the mainnet bundle: \"$s\" in $out"; fail=1; }
  else [ "$net" = mainnet ] || { echo "missing ticket string \"$s\" in the $net bundle (the check would prove nothing)"; fail=1; }; fi
done
# The sitemap lists /concerts only where concerts are on.
if grep -qF "/concerts<" "$out/sitemap.xml"; then [ "$net" = mainnet ] && { echo "/concerts in the mainnet sitemap"; fail=1; }
else [ "$net" = mainnet ] || { echo "missing /concerts in the $net sitemap (the check would prove nothing)"; fail=1; }; fi
[ $fail -eq 0 ] && echo "bundle ok ($net, $out): 9 public values, no secret, ticket UI and /concerts in the sitemap $([ "$net" = mainnet ] && echo absent || echo present)"
exit $fail
