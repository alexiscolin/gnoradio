package tickets

import (
	"chain"
	"chain/banker"
	"strconv"
	"testing"
	"time"

	"gno.land/p/gnoradio/store/v0"
	"gno.land/p/nt/testutils/v0"
	catalog "gno.land/r/gnoradio/catalog/v1"
	"gno.land/r/gnoradio/data"
)

// The data realm keeps what every test wrote (gno test runs the tests of a
// package on one store), so each test makes its own wallets and artists with
// who and artist, and reads ids from the calls that create them.

var (
	boss      = chain.PackageAddress("gno.land/r/gnoradio/tickets/v1/dev") // the tickets admin under gno test
	catBoss   = chain.PackageAddress("gno.land/r/gnoradio/catalog/v1/dev") // the catalog admin
	dataOwner = chain.PackageAddress("gno.land/r/gnoradio/data/dev")       // data's owner and guardian
	realmAddr = chain.PackageAddress("gno.land/r/gnoradio/tickets/v1")
	seq       int
)

// who returns a wallet no other test used.
func who(tag string) address {
	seq++
	return testutils.TestAddress(tag + strconv.Itoa(seq))
}

// artist registers a new artist profile for a new wallet; name gets a
// suffix no skeleton folds, so names never collide.
func artist(cur realm, name string) (address, int) {
	const abc = "abcdefghjkpqstwxyz" // no u or v: uu and vv fold to w
	w := who("artist")
	s := ""
	for n := seq; n > 0; n /= len(abc) {
		s = string(abc[n%len(abc)]) + s
	}
	testing.SetRealm(testing.NewUserRealm(w))
	return w, catalog.RegisterArtist(cross(cur), name+" "+s, "")
}

// verify has the catalog admin verify an artist (Verify, then FinalizeClaim
// with the claim dated 72 hours back: catalog/v1 tests the wait) or remove
// the verification.
func verify(cur realm, artistID int, on bool) {
	testing.SetRealm(testing.NewUserRealm(catBoss))
	catalog.Verify(cross(cur), artistID, on)
	if !on {
		return
	}
	rec, _ := data.Get("catalog/claims", store.Pad(artistID))
	testing.SetRealm(testing.NewCodeRealm(data.Writer("catalog")))
	data.Set(cross(cur), "catalog/claims", store.Pad(artistID), store.With(rec, 2, "0"))
	testing.SetRealm(testing.NewUserRealm(catBoss))
	catalog.FinalizeClaim(cross(cur), artistID)
}

// hideArtist hides or restores an artist profile, as catalog moderators do.
func hideArtist(cur realm, artistID int, hidden bool) {
	testing.SetRealm(testing.NewUserRealm(catBoss))
	catalog.HideArtist(cross(cur), artistID, hidden, "test reason")
}

func ugnots(n int64) chain.Coins { return chain.Coins{{Denom: denom, Amount: n}} }

func balance(addr address) int64 { return banker.NewReadonlyBanker().GetCoins(addr).AmountOf(denom) }

func inHours(h int) string {
	return time.Now().Add(time.Duration(h) * time.Hour).UTC().Format("2006-01-02 15:04")
}

// treasuryOn gives GnoRadio a treasury (the realm starts with none) at
// once, as catalog.SetTreasury does 72 h later.
func treasuryOn(cur realm) {
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/gnoradio/catalog/v1"))
	data.Set(cross(cur), "catalog/config", "treasury", who("treasury").String())
}

// fee puts a service fee in force at once, as SetServiceFee does feeDelay
// later (TestServiceFee), so the test clock stays put.
func fee(cur realm, ugnot int64) {
	if ugnot > 0 {
		treasuryOn(cur)
	}
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/gnoradio/tickets/v1"))
	data.Set(cross(cur), cConfig, "fee", strconv.FormatInt(ugnot, 10))
}
