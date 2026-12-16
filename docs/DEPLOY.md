# Deploying GnoRadio

How GnoRadio goes on a public chain, who holds which key, and what to do once it is live.
Onyx runs it (release v2 in force under `nym-alexiscolin000/gnoradio`); mainnet does not yet. The design behind it (a permanent data realm, rules realms that can
be replaced, an owner and a guardian) is in [ARCHITECTURE-v1.md](ARCHITECTURE-v1.md).

## Where it lives

The packages go under the deployer's gno.land name (onyx: next to gnogolf):

```
gno.land/p/nym-alexiscolin000/gnoradio/...           pure packages (text, svg, store, safe, blocks, role)
gno.land/r/nym-alexiscolin000/gnoradio/data          every record and the promo vault (permanent)
gno.land/r/nym-alexiscolin000/gnoradio/tickets/nft   the ticket NFTs (permanent)
gno.land/r/nym-alexiscolin000/gnoradio/{catalog,radio,tickets,home}/v1   the rules, release 1
```

`tools/deploy/stage.py` copies `gno/` with every `gno.land/{p,r}/gnoradio/` path rewritten to
that namespace (no tests, no devseed); `tools/deploy/test_stage.py` checks it. `tools/deploy/deploy.sh`
stages, lints every package with the chain's release (gno v1.8.1 for mainnet and local; for
onyx, which runs v1.9.0-rc.2, it refuses to start without `GNO_TOOLCHAIN=<that release's folder>`
or `GNO=<its gno>`) and refuses to submit if one fails, then submits each package in order with your gnokey key and waits for it to be enabled
before the next: `p/text`, `svg`, `store`, `safe`, `blocks`, `role`, then `r/data`, then
`catalog/v1`, `tickets/nft`, `tickets/v1`, `radio/v1`, `home/v1`.

```sh
GNO=<rc.2's gno> tools/deploy/deploy.sh --dry-run onyx <your gnokey key name> nym-alexiscolin000   # checks, prints, signs nothing
GNO=<rc.2's gno> tools/deploy/deploy.sh onyx <your gnokey key name> nym-alexiscolin000
```

Both chains run `inert` code submission: a submitted package is parked until an approver
enables it, and enabling type-checks its imports, hence one at a time. The script is
resumable: run it again and it skips what is live and waits on what is parked;
`--resubmit` sends a parked package again after a fix (only the same key may).

Deploy release 1 right after `data`: from its first block, `data` names
`<namespace>/{catalog,radio,tickets,home}/v1` its writers, so publish them before anyone else
can. The app then builds with `VITE_GNORADIO_NS=nym-alexiscolin000/gnoradio` (Netlify
environment, applied to the functions too, so the robot reads the same paths).

## Launch policy: free and non-commercial

Decided on 2026-10-08. GnoRadio launches free and non-commercial: the operator takes no fee.

- Ticket service fee 0: leave `tickets.SetServiceFee` unset (the realm's default is 0). A fee, when
  set, is added to the price and goes to GnoRadio (its treasury), never taken from the artist.
- No concerts on mainnet at launch: the mainnet app shows no concert or ticket screen
  (`concertsOn` in `app/src/lib/network.ts`; `app/scripts/check-bundle.sh mainnet` proves the
  bundle holds none). The tickets realms are deployed all the same; the next tickets release
  holds a ticket's price in escrow until the concert has taken place, and turns them on.
- No support fee to the operator: no "+10%" on tips and no direct support. Tips and ticket
  prices go 100% to the artists, as always.
- Listeners and artists still pay their own transactions' gas: that is the chain, not a fee.
- This allows CC BY-NC and BY-NC-SA music next to CC0, BY and BY-SA. ND stays excluded (jingles
  and crossfades could count as adaptation).

Done to launch this way:

- [x] The app still offers the "+10%" and direct support and describes a ticket service fee
      (`SupportSheet`, `lib/features.ts`, About, Legal): hide them and say "no fee" while no
      treasury and no fee are set.
- [x] The catalog realm limits curated imports to CC0, BY and BY-SA (`catalog.gno`, `licenses`):
      widen it to BY-NC and BY-NC-SA, and let `tools/curate` keep them.
- If fees are ever turned on, every NC track must be hidden first (its record stays on chain).

What the launch catalog can draw on, given that its records are written to a public chain for
good:

- **Audius and Jamendo: as pointers only.** Their API terms allow session caching only, so the
  chain keeps no title, name, cover or link of theirs: just what the radio needs (the platform's
  track id `audius:<id>` / `jamendo:<id>`, genre, duration, licence) and an artist record keyed
  by the platform id (`audius-user:<id>`, `jamendo-artist:<id>`), with no name. The app reads
  titles, names and covers live through `/api/meta` (ARCHITECTURE section 6, "Pointers"). An
  artist opting out is a `HideArtist`; a platform ending GnoRadio's access is
  `catalog.HideSource("audius" | "jamendo", from, 50, reason)`, repeated until it returns 0.
  A claimed pointer's owner may fill in their name and titles (their consent, on chain).
  Build a batch with `tools/curate/pointers.py`, import it with `tools/deploy/import.py`.
  Jamendo is free for non-commercial use only: keep the no-fee launch while Jamendo tracks
  are in.
- **Artists from anywhere** may publish on GnoRadio themselves (their own records, their own
  consent).
- **Sources without API terms** (archive.org, artists' own sites, open datasets): fine, under
  their CC licence, with attribution.

### Turning fees on later

1. Hide every NC track first, with the admin `HideTrack` per track. Nothing enforces this:
   `SetTreasury` does not check for visible NC tracks (a counter kept on import, hide and
   artist-hide would cost gas on every hot path), so the order is an operator rule. A bulk
   hide-by-licence can come as a new release when needed.
2. Set the treasury first (`catalog.SetTreasury`). It takes over **72 hours later** by itself
   (`TreasuryChanging` with its `at`; `catalog.TreasuryNext()` and `SupportJSON` "treasuryNext" /
   "treasuryAt" show it meanwhile), and the admin or the guardian can cancel it until then
   (`catalog.CancelTreasury`). The first one waits too.
3. Then, once that treasury is **in force**, set the service fee (`tickets.SetServiceFee`): a fee above 0
   is refused while no treasury is in force ("set a treasury first"), and it too takes over 72 hours
   later (`ServiceFeeChanging`; `FeesJSON` "serviceFeeNext" / "serviceFeeAt"), cancellable by the
   admin or the guardian (`tickets.CancelServiceFee`). So a fee is live about 144 hours after the
   treasury was set; it stays 0 at any moment no treasury is in force.
4. The app and gnoweb show the fee features again by themselves. Concerts and tickets are off in
   the mainnet app for now (`app/src/lib/network.ts`, `concertsOn`): the next tickets release
   holds the price in escrow until the concert has taken place; the tickets realms stay deployed.

### Re-importing a pointer

`ImportTracks` refuses an Audius or Jamendo track already imported (key `track-<audio>` in
`catalog/names`, written by this release: pointers imported before it have none, fine on a
fresh chain). To import one again after a wrong import: `HideTrack`, then
`catalog.ReleaseName("track-audius:<id>")` (admin; allowed only once the track is hidden).
`ReleaseName("audius-user:<id>")` frees a hidden pointer artist's key the same way.

## Costs

Measured on a local chain running mainnet's code (gno v1.8.1) with mainnet's parameters (gas
price 1 ugnot per 1,000 gas, 100 ugnot per stored byte, inert code submission), deploying this
code, sending the setup calls and importing the whole launch catalog on one fresh chain, the
curated-only launch on a second (2026-12-15/16). A fee is spent: the
chain charges the whole fee offered, not the gas used. A deposit is locked: it comes back only if the storage is
freed, so for a permanent catalog count it as spent.

- **Deploy, 12 packages:** 12 x 0.3 GNOT of fees at most (300M gas each; `catalog/v1`, the
  largest, uses 171.8M) = 3.6 GNOT. Storage deposits, taken from the deployer when each package
  is enabled: **135.3 GNOT** (`catalog/v1` 40.3, `safe/v0`'s word list 30.2, `radio/v1` 21.1,
  `tickets/v1` 14.8, `home/v1` 10.6, `data` 7.5, `store` 3.5, `tickets/nft` 3.5, `blocks` 1.5,
  `text` 1.1, `role` 0.6, `svg` 0.6). Each submission allows up to 100 GNOT
  (`-max-deposit`); the deployer must still hold the deposits when the approvers act. The
  approvers pay the enabling gas (566M, 295M of it for `safe/v0`).
- **Setup calls** (guardian handover, robot keys, archive.org, app URL, contact, admin handover:
  the 13 calls of [The setup calls, as commands](#the-setup-calls-as-commands)): 0.39 GNOT of
  fees, 0.26 locked.
- **Launch catalog** (457 artists, 4,788 tracks, 131 albums), signed by the catalog admin.
  `import.py` and `albums.py` simulate each call, then ask the gas it used + 10% + 2M, at the
  live gas price + 5%:

  | Item | Gas used (avg) | Fee | Deposit | All-in |
  |---|---|---|---|---|
  | Track, curated and pointer interleaved (192 batches of 25) | 375M a batch | 0.017 | 0.096 | **0.114** |
  | Artist (`CreateArtist`, 457) | 23M (32M at most) | 0.029 | 0.081 | **0.11** |
  | Album (`CreateAlbum`, 131) | 46M | 0.055 | 0.031 | **0.086** |

  In GNOT, spent (fees) / locked (deposits):

  | Run | Spent | Locked | All-in |
  |---|---|---|---|
  | Deploy, 12 packages (`deploy.sh`) | 3.6 | 135.3 | 138.9 |
  | Setup calls (13) | 0.39 | 0.26 | 0.65 |
  | Tracks and artists (`import.py`: both batches in one run, interleaved) | 96.8 | 498.6 | 595.4 |
  | Albums (`albums.py`) | 7.2 | 4.0 | 11.2 |
  | **Launch total** | **108.0** | **638.2** | **746.2** |
  | A later release of the four rules realms (`deploy.sh --release`, 4 `Propose`, 4 `Ready`) | 1.4 | 56.8 | 58.2 |

  All measured directly on the final realms. The whole launch catalog is 606.6 GNOT (104.0 of
  fees, 502.6 of deposits). The cost per track stays flat as the catalog grows. `import.py
  --dry-run` prints the figure first. Launching with the curated batch only (138 artists, 1,302
  tracks, the 131 albums; no pointers) costs 49.5 spent / 255.9 locked = 305.4 GNOT, deploy and
  setup included.
- **Launch total:** about **746 GNOT** (139.5 deploy and setup, 606.6 catalog); ask for about 860
  with a 15% margin (deposits vary by batch, the gas price can rise, a failed tx still pays).
- **Operations:** the operator signs nothing on a schedule; admin calls (hide, verify) are
  about 0.04 GNOT each: budget 5 GNOT a month.

Both networks start from an empty `data` realm. The radio's flow record layout (`radio/meta
"flow"`) changed during v1's development, so never point these realms at a `data` realm
seeded by an earlier build (a local devnet included): deploy fresh, or restart the devnet.

## Onyx (onyx-1), step by step

1. Toolchain: `~/.cache/gno-toolchains/mainnet-v1.8.1/` (`gno`, `gnokey`; or `GNO=… GNOKEY=…`),
   and your key in gnokey. Onyx runs v1.9.0-rc.2: `deploy.sh` refuses onyx without
   `GNO=<rc.2's gno>` (or `GNO_TOOLCHAIN=<its folder>`), which lints with it. Check your
   address's balance with `gnokey query bank/balances/<addr>`; the release needs about 93 GNOT.
2. `GNO=<rc.2's gno> tools/deploy/deploy.sh --dry-run onyx <key> nym-alexiscolin000`, then without `--dry-run`.
   onyx's approver is automatic: each package is live seconds after its submission; one still
   parked after 3 minutes failed its checks (the script says so). Onyx has this done already:
   the script now only says so; to bring new code there, see [Updating onyx](#updating-onyx).
3. Setup calls ([After the realms are live](#after-the-realms-are-live)): through a gnomcp
   session (`gno_session_propose` with your address as master; you approve it once with your
   gnokey), or with gnokey or Adena directly.
4. Netlify site for onyx ([Netlify](#netlify)), `VITE_NETWORK=onyx` and `VITE_RULES_VERSION=v2`: onyx
   runs radio/v2 (and catalog, tickets, home v2); without it the site calls v1, which is not in force.
   After the v3 `Ready` calls: `VITE_RULES_VERSION=v3` and `VITE_RULES_FROM=<at>` ([Updating onyx](#updating-onyx), step 5).
5. **One test concert, onyx only** (never on mainnet), to try tickets end to end: NFT, service
   fee, door code and check-in. The gnomcp agent key on the `testnet` profile plays the artist:
   1. agent key: `catalog.RegisterArtist("Testnet Band", "A test profile on onyx, not a real artist.")`;
   2. you, as catalog admin: `catalog.Verify(<its id>, true)`, then 72 hours later anyone:
      `catalog.FinalizeClaim(<its id>)` (paid tickets need a verified artist);
   3. agent key: `tickets.CreateEvent("Test concert (onyx)", "Testnet venue, Paris", "", "<a date a few weeks ahead> 20:00", "1", 50)`;
   4. buy a ticket from another account, show it at the door, and check it in from the agent key
      (the artist).

   Cancel it with `tickets.CancelEvent` (agent key) or hide it with `tickets.HideEvent` (admin)
   once the tests are done.
6. Test every flow with **two or more accounts** (artist and listener, tips, picks, tickets,
   verification, sponsored picks) before mainnet.

### Updating onyx

Onyx runs release 1 with v2 in force, so new code reaches it as a new release of the four rules
realms. It was rehearsed with v3 on 2026-12-15/16 (a dry run against onyx, the calls on a
local chain). Every call is yours (`<key>`) unless said otherwise; `gnokey` is mainnet's
(`~/.cache/gno-toolchains/mainnet-v1.8.1/gnokey`).

**What onyx runs (read 2026-12-16 on `https://rpc.onyx.testnets.gno.land`):** `radio/v2.PickRules()`
starts with `1800` (one pick per station every 30 minutes, not an hour), and its data realm, deployed
first and permanent, has `DELAY = 72 * 3600` (`vm/qeval data.DELAY`: 259200), a guardian replacement of
2x DELAY and the owner handed over at once (`vm/qfile data/data.gno`): none of the new `HANDOVER`
or `Veto`. So build **onyx's v3 from `mainnet-readiness` (its latest fixes) plus commit `1a51f97` only** (picks
every 30 minutes), **not `e6675c2`** (the mainnet About page's 12 h). A plain cherry-pick conflicts
(`docs/FEATURES.md`; `queue.gno`'s message now follows `queueCooldown`): apply 1a51f97's change as
`f0a86f6..f426564` carries it, without `queue.gno`:

```sh
git switch -C onyx-v3 mainnet-readiness
git diff f0a86f6 f426564 -- . ':!gno/r/gnoradio/radio/v1/queue.gno' | git apply --index
git commit -m "Picks every 30 minutes per station (1a51f97, for onyx)"
```

From that branch the **realms** match onyx (the rules realms call nothing of the data realm that onyx's
lacks): only onyx's realms come from `onyx-v3`. Build the onyx **site** from `mainnet-readiness-pick`
with `VITE_NETWORK=onyx`: its app has every fix and picks every 30 minutes, as onyx does. Its About
page follows `VITE_NETWORK` (`app/src/lib/network.ts` `releaseDelayHours`): an onyx build says
releases take over 72 hours after they are all on chain (onyx's data realm), a mainnet build 12
hours. The data realm is never redeployed on onyx; a fresh onyx deploy under another namespace
would build a data realm from today's source (12 h): change `releaseDelayHours` before building its site. `deploy.sh --release` refuses a release whose pick cooldown differs
from the radio in force (it reads `PickRules()` on chain): a v3 from `main` alone (an hour) stops
there with nothing submitted.

1. `GNO=<rc.2's gno> tools/deploy/deploy.sh --dry-run --release v3 onyx <key> nym-alexiscolin000`
   (rc.2's `gno` lints with `GNOROOT` set to its source), then without `--dry-run`: it submits
   `catalog/v3`, `tickets/v3`, `radio/v3` and `home/v3`, each live seconds later, and prints
   the four `Propose` calls.
2. Send the four printed calls, as owner. The first:
   `gnokey maketx call -pkgpath gno.land/r/nym-alexiscolin000/gnoradio/data -func Propose -args catalog -args gno.land/r/nym-alexiscolin000/gnoradio/catalog/v3 -gas-fee 30000ugnot -gas-wanted 20000000 -chainid onyx-1 -remote https://rpc.onyx.testnets.gno.land:443 -broadcast <key>`,
   then `radio`, `tickets` and `home`.
3. `Ready` on each v3 realm (any key may):
   `for r in catalog radio tickets home; do gnokey maketx call -pkgpath gno.land/r/nym-alexiscolin000/gnoradio/$r/v3 -func Ready -gas-fee 30000ugnot -gas-wanted 30000000 -chainid onyx-1 -remote https://rpc.onyx.testnets.gno.land:443 -broadcast <key>; done`.
   The last one emits `ReleaseReady` with `at`, also in `data.Writers()`.
4. Wait **72 h**: onyx's data realm, deployed first, keeps 72 h (mainnet's 12 h). Meanwhile the
   owner or the guardian can `Cancel()` it.
5. On the onyx site: `VITE_RULES_VERSION=v3` and `VITE_RULES_FROM=<at>` (Netlify, scope All),
   then redeploy it. (Setting them right after the `Ready` calls works too: the app switches
   at `at` by itself.)
6. The guardian to a second key (onyx's is still the owner):
   `gnokey maketx call -pkgpath gno.land/r/nym-alexiscolin000/gnoradio/data -func GuardianOffer -args <second address> -gas-fee 30000ugnot -gas-wanted 30000000 -chainid onyx-1 -remote https://rpc.onyx.testnets.gno.land:443 -broadcast <key>`,
   then the same with `-func GuardianAccept` and no `-args`, signed by the second key (give it a
   little GNOT from faucet.gno.land first: a key that never received any is refused with "account …
   does not exist").
7. The track durations, as catalog admin: `tools/deploy/durations.py --dry-run onyx <key>
   nym-alexiscolin000` (read 2026-12-16: 309 tracks to correct, about 22 GNOT of fees at most),
   then without `--dry-run`; rerun until it finds nothing.

`p/text` and `tickets/nft` are permanent on onyx (a package path is published once): the host
check in `p/text` and the changes to the ticket NFTs never reach onyx, which keeps the versions
it was deployed with. Mainnet gets them at its first deploy.

## Mainnet (gnoland-1), step by step

Checked on 2026-10-08 (block 642,481):

- **Approval is not automatic.** `vm:p:pkg_approvers` lists four addresses (read 2026-12-15:
  `g1yaaa6rcp4ew5yjzdj4yms596wx2dtrj3a86704`, `g1aeddlftlfk27ret5rf750d7w5dume3kcsm8r8m`,
  `g1ecsuj0q572jr0dhu29q9njtnmw03hyu7tyyvv6`, `g1manfred47kzduec920z88wfr64ylksmdcedlf5`); any one
  of them enables a package. Each of the 12 packages waits for one in turn: ask the gno.land core team
  before deploying (the approver's operators, through the usual gno.land channels: GitHub
  `gnolang/gno` or the team), give them the namespace and the order above, and the lint and
  test results. One approval at a time means 12 round trips unless they batch: plan for days.
- **Namespace.** `nym-alexiscolin000` is registered on mainnet to the owner,
  `g1mpkp5lm8lwpm0pym4388836d009zfe4maxlqsq` (read 2026-12-15:
  `r/sys/users.ResolveName("nym-alexiscolin000")`): nothing to register. Check it again before
  deploying; only that address may publish under `gno.land/{p,r}/nym-alexiscolin000/`.
- **Funds.** `g1mpkp5lm8lwpm0pym4388836d009zfe4maxlqsq` holds 17.64 GNOT on mainnet (read
  2026-12-16, sequence 5). Mainnet has no faucet: it needs about **140 GNOT** (deposits, submissions,
  setup) before the first submission, plus what the launch catalog costs ([Costs](#costs)).
- **Imports.** Every package GnoRadio imports outside its namespace is live on mainnet:
  `p/moul/txlink/v0`, `p/nt/bptree/v0`, `p/nt/grc721/v0`, `p/nt/markdown/sanitize/v0`,
  `r/sys/users`.
- **Not the same VM as onyx any more.** Mainnet runs gno v1.8.1, onyx v1.9.0-rc.2 (check
  `UPGRADES.md` in gnolang/gno before relying on either). Since v1.8.1 the chains refuse a
  transaction signed by a gnokey older than v1.7.1 ("non-canonical encoding … upgrade your
  client"): the scripts sign with `~/.cache/gno-toolchains/mainnet-v1.8.1/gnokey`. rc.2 refuses
  `cur` as an ordinary name (gno #6208); the realms no longer use it. `MsgRun` is allowlisted on
  both, so setup goes through calls, never `maketx run`.
- **gnomcp is read-only on mainnet**: no session. The setup calls go through gnokey (or Adena).

0. **Merge the branch `mainnet-pick-30min` into `main` first** (`git merge mainnet-pick-30min`):
   picks every 30 minutes and the About page's mainnet data realm (12 h releases, 72 h public
   handovers the guardian can veto). Once merged, gnoradio.xyz moves to mainnet and onyx gets its
   own `onyx.gnoradio.xyz` site, built from `mainnet-readiness-pick` with `VITE_NETWORK=onyx` (its
   realms alone come from `onyx-v3`: [Updating onyx](#updating-onyx)): pin the onyx site's Netlify
   branch to it.
1. Fund the owner address (the name is registered already), and give about **1 GNOT** to each other
   key that signs: the second (guardian) key signs `GuardianAccept` and the admin key `AcceptAdmin`,
   and a key that never received GNOT is refused with "account … does not exist". The robot key
   signs nothing on chain (its signature travels inside the listener's transaction): it needs none.
2. `tools/deploy/deploy.sh --dry-run mainnet <key> nym-alexiscolin000`, then without it. The
   script waits (polls every 30 s) and prints how to check a package
   (`gnokey query vm/qpkgmeta_json -data <path> -remote https://rpc.gno.land:443`: `inert` means
   parked) and the approval queue (`vm/qinertpaths`). Ctrl-C and run again later is fine.
3. Setup calls with gnokey, guardian on its second key first, in the block right after the deploy
   and **before** announcing GnoRadio or importing the catalog: until then owner and guardian are
   the deployer's one key, so every `Veto`, `Cancel`, `Pause` and `Endorse` is void against theft
   of that key. `import.py` and
   `albums.py` refuse to sign on mainnet while the guardian is empty or the owner (`--dry-run`
   still prints the cost; `deploy.sh` says so at its end), and no promo can be funded until then.
   A rerun skips what is on chain already, even a batch gnokey reported failed after it landed.
3b. Catalog: `JAMENDO_CLIENT_ID=<the Jamendo client id> tools/curate/check_playable.py launch --fix`
   (without it the Jamendo pointers cannot be resolved and the script stops) until it exits 0 (every file plays, every
   duration is the file's: tools/curate/README.md), then
   `tools/deploy/import.py --password-once mainnet <key> <ns>`: the curated batch and
   `tools/curate/pointers_batch.json` in one run (a genre station plays its tracks in import
   order, so the script interleaves their artists: never import the two batches one after the
   other), then the albums: `tools/deploy/albums.py --password-once mainnet <key> <ns>`
   (131 albums from `tools/curate/albums_batch.json`, about 11 GNOT; `--first 2` to check them first).
4. Netlify site for mainnet, `VITE_NETWORK=mainnet`.

## Netlify

**Recommended: one site per network**, both from this repository (`app/` as base directory):
`gnoradio-onyx` (a netlify.app address is enough) and the public one on mainnet. Separate
sites keep separate variables, function secrets, domains and analytics, and a build of one
never touches the other. (One site with a branch context also works, with every variable
scoped per context; it is easier to get wrong.) Both fit the free plan.

Set every variable in the Netlify UI, scope **All** (builds, functions, edge functions): the
functions read them at run time (`VITE_NETWORK` above all: scoped to Builds only, every function
throws, `app/src/lib/network.ts` `serverNetwork`), and `netlify.toml` must not set them (its values would
override the UI's and pin every site to one chain).

| Variable | onyx site | mainnet site |
|---|---|---|
| `VITE_NETWORK` | `onyx` | `mainnet` |
| `VITE_GNORADIO_NS` | `nym-alexiscolin000/gnoradio` | the same (or the g1 address path) |
| `BOT_SIGNING_KEY` | a robot key | **another** robot key (a key per chain) |
| `OPENAI_API_KEY` | the dedication filter's key | the same or another |
| `VITE_POSTHOG_KEY` | optional | optional |
| `AUDIUS_API_KEY` | the Audius key (api.audius.co/plans), functions only | the same |
| `JAMENDO_CLIENT_ID` | the Jamendo client id (devportal.jamendo.com), functions only | the same |

Not used, keep them out of Netlify: Audius's bearer token (it acts for users; GnoRadio only
reads) and any `VITE_AUDIUS_KEY` (the key stays server-side; plays use `app_name`). Never put a
secret in a `VITE_*` variable: the app reads each by name (`import.meta.env.VITE_<NAME>`, a test
holds it to that), but a single whole read of `import.meta.env` would put every `VITE_*` of the
build in the public bundle.

Turn off **Project configuration > General > Powered by Netlify badge** on each site. On the free
plan Netlify injects its script (`/.netlify/scripts/hud`) at the edge; the site's CSP refuses its
inline script and style, so the badge never shows and every page logs two CSP errors. There is no
`netlify.toml` key for it. If the setting is locked on the free plan, the errors are harmless. Where
the badge does show (a deploy preview, or a CSP loosened one day), it sits fixed at the bottom right,
over the phone's tab bar (Me, Contribute): one more reason to turn it off.

The operator's values live in `app/.env.local` on the build machine (git-ignored, mode 600); the
Netlify CLI can import them without printing them: `netlify link --id <site>`, then
`netlify env:import app/.env.local` (drop the two unused names first), then set `VITE_NETWORK`
and `VITE_GNORADIO_NS` per site, and check the names with `netlify env:list`.

`VITE_NETWORK` sets the chain id, the RPC (the page reads the chain's public RPC directly; both
answer cross-origin requests), the RPC given to Adena and the gnoweb links
(`app/src/lib/network.ts`); `VITE_RPC`, `VITE_CHAIN_ID`, `VITE_WALLET_RPC`, `VITE_GNOWEB` and
`BOT_RPC` override one value each. On mainnet the network badge, the "test GNOT" lines and the
testnet terms line disappear. A production build without `VITE_NETWORK` (or with another value
than `dev`, `onyx`, `mainnet`) fails (`app/vite.config.ts`) instead of falling back to onyx. The
Netlify functions read it at run time, not from the build: scope it to **Builds and Functions**
(All); without it a function throws rather than read or certify for onyx. `npm run check`
builds for onyx unless `VITE_NETWORK` says otherwise (its unit tests run without it).

With `VITE_POSTHOG_KEY` set, turn on **"Discard client IP data"** in the PostHog project settings: the
Legal page says the IP address is discarded, and posthog-js has no client option for it.

## Before mainnet

- [ ] Every flow tested on onyx with several accounts.
- [ ] Guardian on its own key (`Guardian()` shows the second address).
- [ ] Admin of catalog, radio and tickets on its own key, and the admin events watched
      ([Admin key and monitoring](#admin-key-and-monitoring)).
- [ ] Robot keys set on both realms (`catalog.SetBot`, `radio.SetModBot`), private key only in Netlify.
- [ ] The approver contacted and the 12 approvals planned.
- [ ] Mainnet address funded: about 140 GNOT for the deploy, plus the launch catalog
      (`import.py --dry-run` prints it; about 0.12 GNOT a track, its artist included). The name is registered already.
- [ ] PostHog project: Discard client IP data on (the Legal page says the IP is discarded).
- [ ] Legal, blocking for a public launch: a private contact for notices and data requests
      (GDPR art. 13, DSA), the publisher's identity, SACEM/SPRE for the radio, an Audius API
      key and their terms on storing their data on chain, a lawyer on the ticket service fee
      and the treasury, and your employment contract checked.

## Keys and roles

Whoever deploys becomes the data realm's owner and guardian, and the admin of catalog, radio
and tickets (home follows the catalog admin). Every role is passed on in two steps (offered,
then accepted) and can be renounced; an admin survives a new release of the rules.

| Role | Can | Cannot |
|---|---|---|
| **Admin** (catalog, radio, tickets) | moderate (hide, resolve reports, restore dedications, unmute), allow hosts, set the robot keys, the treasury, the service fee, the app URL (each of these three takes over 72 h later; the admin or the guardian can cancel it until then) and contact line; reassign an imported (curated or Audius) profile with `ResetOwner` + `AssignArtist`, or verify an owned one with `Verify`: either opens its future tips to that wallet only after a public 72 h wait (a pending claim `FinalizeClaim` applies; the guardian or the admin can `CancelClaim` it); pass the role on with `OfferAdmin` / `AcceptAdmin`, or `RenounceAdmin` | take a tip, ticket money or support already paid (they are paid out in the same transaction), reassign a profile an artist registered themselves, touch the artists' promo budgets, pause or replace the rules |
| **Owner** (data realm) | propose a new release of the rules (it takes over 12 h after it is on chain and ready; onyx's data realm, deployed first, keeps 72 h), cancel it, pause and resume writes, pass the role on (`Offer`, then `Accept` by the new owner 72 h later at the earliest), renounce it (`Offer(<data's own address>)`, then `Renounce` 72 h later at the earliest), replace the guardian 72 h after announcing it (`GuardianReplace`; 30 days after a guardian veto) | write data, move anyone's money, skip the 12 h delay, hand over its role or the guardian's faster than 72 h, overrule a veto other than by waiting 30 days |
| **Guardian** (data realm) | pause writes (while there is an owner), cancel a release not yet in force, cancel a pending catalog claim (`catalog.CancelClaim`: a reassignment by a stolen admin key), veto a pending owner change, renounce or guardian replacement, naming its address (`Veto("owner", <to>)`, `Veto("guardian", <to>)`), endorse a pending owner change so the owner key can no longer withdraw or replace it (`Endorse(<to>)`), cancel a pending treasury, ticket fee or app link (`catalog.CancelTreasury`, `tickets.CancelServiceFee`, `home.CancelAppURL`), hand its role to another address (two steps), renounce it | propose, resume, change the owner, veto the replacement announced after its veto, write data, move money |

Reads and promo withdrawals (`data.VaultWithdraw`, by the funder) keep working while
anything is paused. A stolen admin key can hide content, point the robot keys elsewhere,
change the treasury and reassign imported profiles (and so their future tips) to a wallet of
its own, but it cannot take money already paid or touch self-registered profiles or promo
budgets: pause from the guardian and move the admin role at once. The next admin is whoever
it offers the role to, so check the address twice.

Before a handover, end any Quick actions session on the address (Turn off Quick actions in
the app, which revokes it on chain): the old admin before `OfferAdmin`, the new one before
`AcceptAdmin`. An address holding a role must not keep a session that signs for it.

### Why a guardian, and why another key

GnoRadio holds money (artists' promo budgets in the data realm's vault); gnogolf holds scores,
so it has an owner only. With a guardian on a **different key**, a stolen owner key is not the
end: during the 12 h before a malicious release takes over, the guardian pauses and cancels it.
If owner and guardian are the same key, the guardian protects nothing: whoever steals the key
has both roles.

- **Owner:** your everyday address (`g1mpkp5lm8lwpm0pym4388836d009zfe4maxlqsq`, nym-alexiscolin000).
- **Guardian:** a second address of yours, on a key kept apart: a second Adena account on
  another device, a gnokey key on an offline machine, or a hardware wallet. It is almost never
  used.

At deploy both roles are the deployer's address. Move the guardian in the block right after the
deploy, before announcing GnoRadio: until then a stolen deployer key holds both roles, and no veto,
cancel or endorsement can stop it. In any case before GnoRadio holds sums
that matter: until the guardian is a key apart from the owner, `catalog.FundPromo` is refused,
so no promo budget can be funded.

A stolen guardian key alone can keep pausing writes and cancelling releases (no money moves,
reads and withdrawals go on), and can move the guardian role to the thief's own key, so the
holder cannot hand it on any more. The owner's way out: `GuardianReplace(<fresh address>)` on
`data`. The fresh address becomes guardian 72 h later (`data.HANDOVER`), and the guardian can veto
it (`Veto("guardian", <fresh address>)`) once: the owner then announces it again, and that one waits 30 days
(`data.SLOW`) and cannot be vetoed; meanwhile the owner resumes after each pause. The same calls
in a thief's hands (a stolen owner key) are public and vetoed by the guardian: handing the owner
role over waits 72 h (`Offer`, then `Accept`), and so does renouncing it (`Offer` to the data
realm's own address, then `Renounce`), a guardian replacement 72 h, then 30 days after a
veto, while the guardian cancels each release the thief proposes and funders withdraw.
`GuardianReplace("")` and `Offer(<owner>)` withdraw an announced change; `Writers()` shows them
as `nextGuardian` / `guardianAt` / `guardianVetoable` and `pendingOwner` / `ownerAt` /
`ownerEndorsed`, and the home page's banner says so with their dates. The guardian's `Veto`
names the address it saw, so an offer swapped in just before is not vetoed by mistake: read
`Writers()` again and veto that one.

To move the owner role to a fresh key while the old one may be copied (the thief could
re-offer within the 72 h and restart the clock each time): `Offer(<fresh address>)` from the
owner key, check `Writers()` "pendingOwner", then `Endorse(<fresh address>)` from the guardian
key. From then on the owner key's `Offer` is refused; 72 h after the offer the fresh key calls
`Accept`. If another address shows up before the endorsement, veto it and offer again.

### Admin key and monitoring

Most admin calls act at once. Where money is concerned they wait 72 hours in public, and the
guardian (or the admin) can cancel them meanwhile: `AssignArtist` (giving a profile) and
`Verify(id, true)` (verifying an owned one) only record a pending claim, public on the moderation
page, which `FinalizeClaim` then applies (`CancelClaim` drops it, a fresh import included; a
robot key change, `SetBot`, voids them too); `SetTreasury`, `SetServiceFee` and `SetAppURL`
record the new value, which takes over by itself 72 hours later (`CancelTreasury`,
`CancelServiceFee`, `CancelAppURL` drop it). Admin handovers (`OfferAdmin` / `AcceptAdmin`) stay
immediate: they give no power over money that is not delayed and cancellable. The defence is
also operational:

- **A key of its own.** The deployer is the admin, and it signs the launch catalog
  (`import.py`, `albums.py`) with a password typed many times. Once the catalog is in,
  `OfferAdmin(<admin address>)` on catalog, radio and tickets (home follows the catalog),
  `AcceptAdmin()` from that key. Keep it off the everyday machine, apart from the owner and
  guardian keys, and with no Quick actions session.
- **Watch the admin's moves.** Each one emits an event: `TreasuryChanging`, `ServiceFeeChanging`,
  `AppURLChanging` (each with its `at`), `OwnerReset`,
  `ArtistClaimed`, `ClaimProposed` (an empty `proof` is the admin's: `AssignArtist` or `Verify`), `BotSet` (catalog), `RoleOffered`/`RoleChanged` (each realm's admin). Poll them
  from an indexer, or at least read the state daily:
  `gnokey query vm/qeval -data 'gno.land/r/<ns>/gnoradio/catalog/v1.TreasuryNext()' -remote https://rpc.gno.land:443`
  (`("" address) (0 int64)` when nothing is pending), `tickets/v1.FeesJSON()`, `home/v1.AppURLNext()`
  and `catalog/v1.Admin()`; the owner and guardian changes in `data.Writers()`. Every 72 h
  delay is the same, so one check every day or two catches each of them in time.
- **If it moves unexpectedly:** the guardian pauses every role (`data.Pause("", true)`): no
  tip, support or ticket goes through a paused role; it cancels a pending reassignment or moderator verification with
  `catalog.CancelClaim(<artist id>)`. Then, as admin from a safe key if you still hold it, undo
  it (`ResetOwner`), the guardian cancels a pending treasury, fee or app link (`CancelTreasury`,
  `CancelServiceFee`, `CancelAppURL`), and move the role.

### Moving the guardian to the second key

Two transactions, on `gno.land/r/nym-alexiscolin000/gnoradio/data`:

1. From the current guardian (your everyday key): `GuardianOffer(<second address>)`.
2. From the second key: `GuardianAccept()`.

Check with `Guardian()` (a read). Only the guardian hands its role on this way; the owner's
only call on the role is the slow `GuardianReplace` above.

## After the realms are live

0. Move the guardian to its own key ([below](#moving-the-guardian-to-the-second-key)) first:
   the catalog tools refuse mainnet until it is done.
1. Robot keys: `catalog.SetBot` and `radio.SetModBot` with the robot's public key (the private
   one only in Netlify, `BOT_SIGNING_KEY`; [VERIFICATION.md](VERIFICATION.md)).
2. `catalog.SetTreasury`: skipped for the free, non-commercial launch (no treasury by default;
   see [Launch policy](#launch-policy-free-and-non-commercial)). Without one, support is refused.
3. `catalog.AllowHost("archive.org", true)` if it is not allowed yet (`HostAllowed`), and any
   other https host the catalog uses.
4. `home.SetAppURL` to the app's public URL, so gnoweb links to the app and its Legal page (it
   takes over 72 hours later, the first time too, and the home page says so meanwhile: set it
   right after the deploy);
   `home.SetContact` for the contact line on the rights-notice page.
5. `tickets.SetServiceFee` (ugnot, 10 GNOT at most): skipped for the free launch (fee 0 by default).
6. Launch catalog: build `tools/curate/import_batch.json` (`curate.py batch`), check it with
   `tools/curate/check_playable.py launch --fix` (a duration longer than its file is dead air on
   the radio), then `tools/deploy/import.py [--dry-run] <onyx|mainnet> <key> nym-alexiscolin000` as the catalog
   admin. It imports `import_batch.json` and `pointers_batch.json` in one run, in an order that
   spreads each genre's artists over its station (a station plays its tracks in import order). It creates the missing artists, then calls `radio.ImportTracks` per 25 tracks (each joins
   its genre station in the same transaction, so nothing waits for `Sync`; imports skip New this week), prints the cost first and
   resumes where it stopped (`import_done.<net>.<namespace>.json` next to the batch: one per network and namespace). GnoRadio runs no robot that transacts: after
   the launch, artists' publications pay for their own stations.
7. Netlify: the variables in [Netlify](#netlify), scope "All". Without `VITE_GNORADIO_NS`
   there, the link previews query `gno.land/r/gnoradio/...` and fall back to the default card.
8. Move the catalog, radio and tickets admin to its own key once the catalog is in
   ([Admin key and monitoring](#admin-key-and-monitoring)).
9. Audius and Jamendo keys (`AUDIUS_API_KEY`, `JAMENDO_CLIENT_ID`) in Netlify, functions only (table above). `JAMENDO_CLIENT_ID` is mandatory once Jamendo pointers are imported: without it they stay unnamed and silent (Audius pointers are still named).
10. Before the public launch: a private contact for notices and data requests (GDPR art. 13, DSA), shown on the Legal page.

### The setup calls, as commands

Mainnet, with mainnet's gnokey (`<owner key>`, `<second key>`, `<admin key>` are gnokey key
names; at deploy the owner key is also the admin, and stays it until step 8: sign steps 0-4
with `<owner key>`). For onyx: `-chainid onyx-1 -remote
https://rpc.onyx.testnets.gno.land:443`. Each call used 5-17M gas and locked under 0.09 GNOT
in the rehearsal (2026-12-15); the fee is for 30M gas at 1 ugnot per 1,000 gas (if a call is
refused for its fee, read the live price with `gnokey query auth/gasprice -remote …` and raise
`-gas-fee`). Use the realms the data realm names: `v1` at launch, `data.Writer("catalog")`
after a release. The block runs as is in bash and zsh; pasted into an interactive zsh, run
`setopt interactive_comments` first, or zsh reads the `#` lines as commands.

```sh
GNOKEY=~/.cache/gno-toolchains/mainnet-v1.8.1/gnokey
R=gno.land/r/nym-alexiscolin000/gnoradio
# an array, so that bash and zsh both pass each flag as its own word
TX=(-gas-fee 30000ugnot -gas-wanted 30000000 -max-deposit 1000000ugnot -chainid gnoland-1 -remote https://rpc.gno.land:443 -broadcast)

# Each signing key needs GNOT first ("account … does not exist" otherwise): about 1 GNOT each
for a in <second address> <admin address>; do $GNOKEY maketx send -to $a -send 1000000ugnot -gas-fee 10000ugnot -gas-wanted 10000000 -chainid gnoland-1 -remote https://rpc.gno.land:443 -broadcast <owner key>; done

# 0. Guardian to the second key, then check
$GNOKEY maketx call -pkgpath $R/data -func GuardianOffer -args <second address> "${TX[@]}" <owner key>
$GNOKEY maketx call -pkgpath $R/data -func GuardianAccept "${TX[@]}" <second key>
$GNOKEY query vm/qeval -data "$R/data.Guardian()" -remote https://rpc.gno.land:443

# 1. Robot key: a fresh Ed25519 seed (32 bytes, 64 hex) per chain, in a file only you can read,
#    never printed and never committed; then its public key (64 hex, public) to both realms
(umask 077; node -e 'console.log("BOT_SIGNING_KEY=" + require("crypto").randomBytes(32).toString("hex"))' > bot-mainnet.env)
BOT_PUB=$(node -e 'const c = require("crypto"), s = require("fs").readFileSync(process.argv[1], "utf8").split("=")[1].trim(); console.log(c.createPublicKey(c.createPrivateKey({key: Buffer.from("302e020100300506032b657004220420" + s, "hex"), format: "der", type: "pkcs8"})).export({format: "der", type: "spki"}).subarray(-32).toString("hex"))' bot-mainnet.env)
$GNOKEY maketx call -pkgpath $R/catalog/v1 -func SetBot -args $BOT_PUB "${TX[@]}" <owner key>
$GNOKEY maketx call -pkgpath $R/radio/v1 -func SetModBot -args $BOT_PUB "${TX[@]}" <owner key>
netlify link --id <mainnet site id> && netlify env:import bot-mainnet.env   # then keep the file offline or delete it

# 3. archive.org, if HostAllowed says false
$GNOKEY query vm/qeval -data "$R/catalog/v1.HostAllowed(\"archive.org\")" -remote https://rpc.gno.land:443
$GNOKEY maketx call -pkgpath $R/catalog/v1 -func AllowHost -args archive.org -args true "${TX[@]}" <owner key>

# 4. App link and contact line on gnoweb
$GNOKEY maketx call -pkgpath $R/home/v1 -func SetAppURL -args https://<the app's domain> "${TX[@]}" <owner key>
$GNOKEY maketx call -pkgpath $R/home/v1 -func SetContact -args "<contact line, 120 characters at most>" "${TX[@]}" <owner key>

# 8. Admin to its own key, once the catalog is in (home follows the catalog)
for r in catalog radio tickets; do $GNOKEY maketx call -pkgpath $R/$r/v1 -func OfferAdmin -args <admin address> "${TX[@]}" <owner key>; done
for r in catalog radio tickets; do $GNOKEY maketx call -pkgpath $R/$r/v1 -func AcceptAdmin "${TX[@]}" <admin key>; done
```

The seed is what `app/netlify/bot.ts` reads (`BOT_SIGNING_KEY`, 64 hex); the public key line
above derives it the way `bot.ts` signs (PKCS#8 around the seed). `SetBot` voids pending claims
signed with an earlier key and refuses the key it already has.

## Upgrading the rules later

1. Deploy the new rules realms (`catalog/v2`, `radio/v2`, `tickets/v2`, `home/v2`) under the
   same namespace. Release the four together, always: they call each other by path (radio's
   `TipOnAir` calls `catalog/v1` statically, home reads all three), so a release of one alone
   leaves the others calling a retired writer, which `data` refuses. Their `gnomod.toml` must have no `private` and no `replace`: a private
   package can be re-uploaded after the delay (checked on a v1.5.0 gnodev: a second
   `addpkg` of a `private = true` realm replaced its code; a normal one is refused with
   `PkgExistError`). Check it on gnoweb's source view before `Propose`, and again before
   the 12 h are over.
2. As owner, on `data`: `Propose(<role>, <new realm path>)` for each role in the release.
3. Call `Ready()` on each new realm (anyone may); 12 h after the last one, the whole release
   takes over at once. The data stays where it is: nothing is copied, no deposit is paid again.
   Admins carry over. Right after the `Ready` calls, set `VITE_RULES_VERSION=v2` and
   `VITE_RULES_FROM=<at>` (the `at` of `data.Writers()`) on the site (Netlify, scope All) and
   redeploy it: the app talks to the old realms until `at`, then to the new ones on its own
   (`app/src/lib/realms.ts`).
   `tools/deploy/deploy.sh --release v2 <net> <key> <ns>` deploys the four realms and prints
   the `Propose` calls; anyone then calls `Ready` on each of them. On onyx, step by step:
   [Updating onyx](#updating-onyx).
4. During those 12 h anyone can read the new code on gnoweb; the owner or the guardian can
   `Cancel()` it.

## In an emergency

- Bug in the rules: owner or guardian `Pause("", true)` (every role) or `Pause("<role>", true)`;
  the owner resumes with `Pause(..., false)` once fixed, or proposes a fixed release.
- Owner key stolen: the guardian pauses and cancels any release the thief proposes and vetoes
  its owner change or renounce (`Veto("owner", <to>)`) and its first guardian replacement
  (`Veto("guardian", <to>)`); a second replacement then waits 30 days and cannot be vetoed:
  meanwhile keep cancelling, tell funders to withdraw their promo budgets, and move the owner
  role to a fresh key with the guardian's `Endorse` (above).
- Guardian key stolen: as owner, `GuardianReplace(<fresh key>)` (72 h; if the thief vetoes it,
  announce it again: 30 days, unvetoable), and resume after each pause until it takes over.
- `Offer(<data's own address>)`, then `Renounce()` 72 h later, makes the rules permanent for
  good: no release, no pause, ever (the guardian can veto it meanwhile). Only for a
  GnoRadio meant to run on its own forever.
