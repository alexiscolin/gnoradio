# Features and promises

What GnoRadio promises, how each promise is kept, and what checks it. "Realm" means the
rule lives in the on-chain code, so no app or server can bypass it. The realms are release 1
of the rules on a permanent data realm ([ARCHITECTURE-v1.md](ARCHITECTURE-v1.md)).
Tests named below are in `gno/r/gnoradio/{data,catalog/v1,radio/v1,tickets/v1,home/v1}`.
"Manual devnet run" means a full run by hand on a local devnet on 2026-10-07, not a test in
the repository.

## Promises

| Promise | How it is kept | Checked by |
|---|---|---|
| Listening is free and needs no wallet | The app reads the chain without signing; audio comes from IPFS, Arweave, archive.org, Audius or Jamendo | e2e `app.spec.ts` (scenarios 1 to 4) |
| Everyone on a station hears the same second | The schedule is on-chain; players compute the offset from block time; jingles play over the music without shifting it | radio `TestScale*`, e2e scenario 3 |
| GnoRadio pays nothing to run | Listeners and artists sign and pay their own transactions; a published track joins its stations in the artist's own transaction (`radio.PublishTrack`), so no robot transacts for GnoRadio; robots only sign certificates off-chain | radio `TestPublishJoinsStations`, `z_gas_publish_*` filetests; catalog `TestTrackWritesRadioOnly` |
| GnoRadio never holds your money | Tips, tickets and support are paid out in the same transaction; promo budgets sit in the data realm's vault with no admin power over them and can be withdrawn by their funder at any time, even while GnoRadio is paused; the rules realms end every transaction holding nothing | catalog `TestTipSplitsAndGuards`, `TestSponsoredPickMoney`, `TestTipCannotSpendBudgets`, `TestRulesHoldNothing`; tickets `TestRulesHoldNothingAndRefundWording` (price to the artist, fee to the treasury, the realm at 0), `TestExactAmount`, `TestPaidLimit`, `TestCreateAndBuy`; data `TestVaultInvariant`, `TestWithdrawWhilePaused` |
| Tips reach the artist, not GnoRadio | 100% to the artist and their collaborators, minus the promo share the artist chose (it goes to the picker and the link's sharer, never to the tipper, the artist or a collaborator; collaborators split what is left); 0% to GnoRadio; the +10% for GnoRadio is optional and off by default | catalog `TestTipSplitsAndGuards`, `promo_test.gno`, app `SupportSheet.test.tsx` |
| Only artists who proved a page can receive money | Tips and paid tickets need a verified profile: a code on the artist's own Audius bio or domain, a robot certificate, then a public 72-hour wait. The moderator can also verify a profile by assigning it (`AssignArtist`) or, once it has an owner, with `Verify`; curated imports are verified only that way. Both wait the same public 72 hours, which the guardian or the moderator can cancel, so a stolen moderator key cannot redirect tips at once. A ✓ proves control of that page or domain, not a legal identity: the host is shown next to every robot-verified ✓, and a moderator-verified one says "verified by the GnoRadio moderator" (artist page, Browse, Community, gnoweb; link previews show no ✓) so a look-alike domain is visible | catalog `z_cert_filetest.gno` (real certificates, bound to the chain and the data realm), robot `verify.test.ts`; tickets `TestCreateAndBuy` (a paid ticket of an unverified artist is refused), catalog `TestReimportCannotRedirect`, `TestRegisterVerifyCannotRedirect` |
| Picks are fair | One pick per listener per station every 30 minutes, one waiting per listener per station, 2 per artist, a track not again on a station within 3 hours, genre stations take only their genre, "New this week" only new tracks, at most 2 hours of picks ahead, 30 waiting per station, 4 booked picks per station and UTC hour (aired ones included), 15 booked waiting at most | radio `radio_test.gno`, `book_test.gno`, `fix_test.gno`, `TestBookedHalfQueue`, `TestHourCapCountsAired` |
| Dedications are safe without a human moderator | Checked before the transaction (on-chain word filter, then a moderation model); the robot signs a certificate bound to the listener, the station and the exact text, valid 10 minutes (the realm refuses more than 15); three reports hide one, from listeners with the sponsored-pick reputation (a first pick 7 days old, 3 normal picks in the last two 15-day periods); a second hidden dedication within a week mutes the author for a week, and the robot refuses a muted author before asking the model | radio `note_test.gno`, `TestReportNeedsReputation`, `safe` corpus (150 attacks / 150 legit texts), robot `dedication.test.ts` |
| Your pick is never cut and never cuts a song | Picks start at a track boundary (on Main at once, over the hour's simulcast); booked picks are re-timed, never pushed | radio `TestBookAlignAndAround`, `TestRealignNowPickAfterGap` |
| Sponsored picks cannot be farmed | The artist refunds the pick, fee and deposit (0.2 GNOT by default, enough that a sponsored pick costs the listener nothing; 0.01–0.5 as the artist sets it), reserved at pick time and paid after airing; quotas per artist, station and wallet; a reputation of a first pick 7 days old and 3 normal picks in the last two 15-day periods | radio and catalog `sponsor_test.gno` |
| Costs stay flat as the catalog grows | Ordered trees in the data realm, records chunked by 8, likes packed by ranges of 512, fixed-size rotation blocks, bounded schedules | gas and deposit goldens at 5,000 and 20,000 tracks (`filetests/z_gas_*` in catalog, radio and tickets), `blocks` `TestCodecMatchesList`, home `TestGasSeeded` |
| Artists keep control of their work | Edit a track's info and file links, hide (and show again) their own tracks, albums or profile, cancel their own concerts, all in the app; every moderation removal carries a public reason; a rights notice works through a GitHub issue, without a wallet | catalog `TestHideOwn`, `TestModeration`; radio `TestHideOwnTrackKeepsRotationGapless` (a hidden track leaves its slots in the same transaction); tickets `TestCancelAndModeration`, `TestCheckInCancelledAndAmpersand`; Legal page |
| Everything is public and checkable | Every action is a transaction; gnoweb renders every page from the chain | home `TestPages`, `TestGnowebPages`, manual devnet run (19 pages) |
| Visits are measured without knowing who you are | Anonymous PostHog EU audience measurement, no banner: nobody identified, addresses scrubbed from every event, one click on the Legal page stops it; nothing loads without a key ([ANALYTICS.md](ANALYTICS.md)) | app `analytics.test.ts` |
| The rules can be upgraded without moving the data, and never by surprise | Every record lives in one permanent data realm; its owner proposes new rules realms, which take over 12 hours after they are all on chain (`data.DELAY`; onyx's data realm, deployed earlier, keeps 72 hours); a separate guardian can pause and cancel a release; the owner role changes hands, is renounced and the guardian is replaced only 72 hours after it is announced, in public, and the guardian can veto each (naming what it vetoes) and lock an owner change it approves against a stolen copy of the owner key (`Endorse`), except a replacement announced after a veto, which waits 30 days (onyx's data realm: the guardian replaced 144 hours after announcing it, no veto, the owner handed over at once); the admin's treasury, ticket fee and app link also take over 72 hours after they are set, and the admin or the guardian can cancel them meanwhile; promo budgets cannot be funded until the guardian is a key apart from the owner; admins carry over | data `TestReleaseTakesOverAfterDelay`, `TestOwnerHandover`, `TestGuardianVeto`, `TestRenounceIsAnOwnerChange`, `TestEndorseLocksTheOffer`, `TestVetoNamesItsTarget`, `TestBadEndorsementEndsWithTheGuardian`, `TestLostGuardian`, `TestGuardian`, `TestThiefGuardianIsReplaced`, `TestPauseResumeRenounce`; catalog `TestTreasuryWaits`, tickets `TestServiceFee`, home `TestAppURL`; catalog `TestAdminFollowsMirror`, `TestFundPromo`, `TestAssignDelayed`; `z_release_filetest.gno` in catalog, radio and tickets; tickets/nft `TestReleaseMovesMinter` |

## Features

**Listen**
- Live stations: Main (simulcasts one genre station an hour, by time of day), 20 genre stations, New this week, Listeners' choice.
- Library: search, genres, artists, albums, playlists, on-demand playback, drag to seek; tracks in four orders (mix of the day, most liked, most tipped, newest).
- Your library: the tracks you saved (in the browser) and the ones you liked (on-chain).
- Station jingles on tune-in and at the top of each hour (radio only), matched to the genre on Main.
- On a phone, a tab bar with every section of the sidebar.
- Media keys and lock screen: play/pause, next/previous station on the radio, next/previous track in the library.

**Take part**
- Pick next: choose a track for everyone, right away or at a set time (15 minutes to 24 hours ahead), with an optional dedication shown on air.
- Like, save, follow artists, make public playlists and edit your own.
- Tip an artist, or tip during a pick: the picker and whoever shared the link get the artist's promo share, when the artist set one. A tip on your own pick shares nothing, with you or with a link you name.
- Sponsored picks: an artist can refund listeners who play them.
- Curator stats and a weekly top (the per-station weekly top is on gnoweb); public listener pages with a generated nickname until a gno.land name is registered.
- Support GnoRadio (optional), report content; contact the publisher through a GitHub issue (public: no personal data in it).

**For artists**
- Register, publish and edit tracks (IPFS or Arweave), splits with collaborators; albums on gnoweb.
- Verify the profile (Audius bio or own domain), then turn tips on.
- Promo share (opt-in, 0–20%; 0% until set) and sponsored-pick budget, withdrawable at any time.
- Concerts (onyx and devnets only for now: the mainnet app shows no concert or ticket until the next tickets release, which holds the price in escrow until the concert has taken place; the realms are deployed): free or paid tickets (NFTs). The ticket price goes 100% to the artist; a service fee, when the admin sets one (10 GNOT at most), is added on top and goes to GnoRadio (its treasury). Holders can give a ticket to another wallet from Me; the artist can cancel their concert from its ticket (refunds are the artist's to make: tickets are not refunded automatically). At the door the holder taps Show at the door and the QR shows; the artist scans it and the door page shows a fresh code; the holder enters it and their wallet signs `tickets.Present` with it (proof they hold it, valid 10 minutes); the door page then shows who presented it and when, and the artist checks the holder in. A copied QR gets another code, so it cannot use the holder's signature. The door opens 12 hours before the start and closes 12 hours after it (tickets `TestPresentThenCheckIn`, `TestGiftAndCheckIn`). Before the Buy button the card says the whole cost: price, service fee, network fee, storage deposit, and that only the artist can refund.
- Listeners find concerts by search, this week or this month, free only, city and day.

**Wallets**
- Adena in the browser, quick actions with a session, or gnokey commands to copy. A session's daily cap bounds fees and deposits only: the chain lets it call any function of catalog and radio, so a key stolen from the browser can act as the user there (for an artist: edit their tracks and settings) until it expires (7 days) or is turned off. Sessions are refused to GnoRadio's admin, treasury, owner and guardian addresses.

## Known limits

- Some first actions lock a storage deposit (100 ugnot per byte). Measured on a v1.8.1 devnet with this round's realms (2026-12-16, real transactions and catalog filetests): a wallet's first like 0.10-0.15 GNOT (1,469 bytes for the chain's first), the next ones 0.007; a first follow 0.10 (951-993 bytes), the next ones 0.002; a first support 0.10 (0.19 for the chain's first), the next ones 0.05. The app quotes those firsts and caps each of these calls' deposit (`max_deposit`: 0.17, 0.12, 0.22 GNOT). Measured on the v1 devnet with 5,000 tracks: 0.07 for a pick (0.22 for a listener's first), 0.5 for a wallet's first ticket (0.25 for the next ones and for a free ticket; measured on a v1.8.1 devnet, 2026-12-15), 0.55 to open a promo budget.
- Audius and Jamendo tracks are pointers: their titles, names and covers are read live (`/api/meta`, cached); a search reads every pointer's title first, so the first search of a session waits for it. gnoweb shows "Audius track" / "Jamendo track" for an unclaimed one.
- Past dedications are not kept anywhere readable on-chain; an indexer would be needed for history.
- The app reads the whole catalog on a first visit (then caches it a day); past tens of thousands of tracks it needs an indexer or per-view loading.
- When Main relays a genre whose only playable tracks were dropped from Main, Main is silent for those tracks' turns (rare: drop them from the genre station too).
- Rankings can be inflated by an artist tipping their own track from a second wallet: the coins come back, only rankings move (ARCHITECTURE section 8).
- Features that need several real people (three reports, sponsored payouts, curator shares, the full 72-hour verification) are covered by unit tests only.

## Running the checks

- Realms: see [DEVELOPMENT.md](DEVELOPMENT.md) (`gno test ./gno/...`).
- App and robot: `cd app && npm run check`.
- End to end, with the devnet running: `cd app && npm run e2e`.
