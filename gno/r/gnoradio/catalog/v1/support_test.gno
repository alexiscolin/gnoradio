package catalog

import (
	"strings"
	"testing"

	"gno.land/p/gnoradio/text/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/p/nt/urequire/v0"
	"gno.land/r/gnoradio/data"
)

// treasuryTo points the treasury at a fresh wallet and returns it.
func treasuryTo(cur realm) address {
	to := who("treasury")
	treasuryNow(cur, to)
	return to
}

// treasuryNow puts a treasury in force at once, as SetTreasury does
// claimDelay later (TestTreasuryWaits), so the test clock stays put.
func treasuryNow(cur realm, to address) {
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/gnoradio/catalog/v1"))
	data.Set(cross(cur), cConfig, "treasury", to.String())
}

// A treasury change is public for claimDelay, then takes over by itself;
// the admin or the guardian cancels it meanwhile, a new one restarts the
// clock.
func TestTreasuryWaits(cur realm, t *testing.T) {
	old, dave, erin := treasuryTo(cur), who("dave"), who("erin")
	testing.SetRealm(testing.NewUserRealm(boss))
	SetTreasury(cross(cur), dave)
	next, at := TreasuryNext()
	uassert.Equal(t, old, Treasury())
	uassert.Equal(t, dave, next)
	uassert.Equal(t, now()+claimDelay, at)
	urequire.True(t, strings.Contains(SupportJSON(), `"treasury":"`+old.String()+`","treasuryNext":"`+dave.String()+`","treasuryAt":`+text.Itoa64(at)+`,`), SupportJSON())
	testing.SkipHeights(claimDelay/5 - 2)
	SetTreasury(cross(cur), erin) // restarts the clock
	testing.SkipHeights(claimDelay/5 - 2)
	uassert.Equal(t, old, Treasury())
	testing.SkipHeights(3)
	uassert.Equal(t, erin, Treasury())
	next, at = TreasuryNext()
	uassert.Equal(t, address(""), next)
	uassert.Equal(t, int64(0), at)

	// cancelled by the admin or the data guardian, nobody else
	SetTreasury(cross(cur), dave)
	testing.SetRealm(testing.NewUserRealm(who("carol")))
	uassert.AbortsWithMessage(t, cur, "catalog: admin only", func() { CancelTreasury(cross(cur)) })
	testing.SetRealm(testing.NewUserRealm(data.Guardian()))
	CancelTreasury(cross(cur))
	uassert.AbortsWithMessage(t, cur, "catalog: no treasury change pending", func() { CancelTreasury(cross(cur)) })
	testing.SetRealm(testing.NewUserRealm(boss))
	SetTreasury(cross(cur), "")
	CancelTreasury(cross(cur))
	testing.SkipHeights(claimDelay/5 + 1)
	uassert.Equal(t, erin, Treasury())
	SetTreasury(cross(cur), "") // switching support off waits too
	uassert.Equal(t, erin, Treasury())
	testing.SkipHeights(claimDelay/5 + 1)
	uassert.Equal(t, address(""), Treasury())
	uassert.AbortsWithMessage(t, cur, "catalog: no treasury change pending", func() { CancelTreasury(cross(cur)) })
	treasuryNow(cur, "") // the next test starts its clock afresh: leave nothing pending
}

func TestSupportGnoRadio(cur realm, t *testing.T) {
	dave := treasuryTo(cur)
	carol := who("carol")
	_, total0, n0, month0, _ := SupportInfo()
	testing.IssueCoins(realmAddr, ugnots(8*ugnot))
	testing.SetOriginSend(ugnots(5 * ugnot))
	testing.SetRealm(testing.NewUserRealm(carol))
	SupportGnoRadio(cross(cur))
	uassert.Equal(t, int64(5*ugnot), balance(dave))
	testing.SetOriginSend(ugnots(3 * ugnot))
	SupportGnoRadio(cross(cur))
	uassert.Equal(t, int64(0), balance(realmAddr))
	_, total, n, _, _ := SupportInfo()
	uassert.Equal(t, total0+8*ugnot, total)
	uassert.Equal(t, n0+1, n)

	js := SupportJSON()
	urequire.True(t, strings.Contains(js, `"total":`+text.Itoa64(total)), js)
	urequire.True(t, strings.Contains(js, `"supporters":`+text.Itoa(n)), js)
	urequire.True(t, strings.Contains(js, `"monthTotal":`+text.Itoa64(month0+8*ugnot)), js)
	urequire.True(t, strings.Contains(js, `"treasury":"`+dave.String()+`"`), js)
	urequire.True(t, strings.Contains(js, `{"address":"`+carol.String()+`","amount":8000000}`), js)

	testing.SetOriginSend(ugnots(10))
	uassert.AbortsContains(t, cur, "support is between", func() { SupportGnoRadio(cross(cur)) })
	testing.SetOriginSend(nil)

	// Admin settings.
	uassert.AbortsWithMessage(t, cur, "catalog: admin only", func() { SetTreasury(cross(cur), carol) })
	testing.SetRealm(testing.NewUserRealm(boss))
	SetMonthlyGoal(cross(cur), 50*ugnot)
	urequire.True(t, strings.Contains(SupportJSON(), `"goal":50000000`))
}

func TestTipWithSupport(cur realm, t *testing.T) {
	dave := treasuryTo(cur)
	alice, aid := artist(cur, "alice")
	bob, carol := who("bob"), who("carol")
	testing.SetRealm(testing.NewUserRealm(alice))
	id := PublishTrack(cross(cur), "Song", 2, "1:40", "CC-BY", "none", "", ipfs, "", "", "", bob.String()+":30", "yes")
	verified(cur, aid)
	_, total0, _, _, _ := SupportInfo()

	// 11 GNOT with 10% support: 10 to the artist side (3 bob, 7 alice), 1 to GnoRadio.
	testing.IssueCoins(realmAddr, ugnots(11*ugnot))
	testing.SetOriginSend(ugnots(11 * ugnot))
	testing.SetRealm(testing.NewUserRealm(carol))
	TipWithSupport(cross(cur), id, 10)
	uassert.Equal(t, int64(7*ugnot), balance(alice))
	uassert.Equal(t, int64(3*ugnot), balance(bob))
	uassert.Equal(t, int64(1*ugnot), balance(dave))
	uassert.Equal(t, int64(10*ugnot), getTrack(rd(), id).Tips)
	uassert.Equal(t, int64(10*ugnot), getArtist(rd(), aid).Tips)
	_, total, _, _, _ := SupportInfo()
	uassert.Equal(t, total0+1*ugnot, total)

	// Rounding: everything attached is paid out, the artist side gets the floor.
	const odd = 1_000_003
	testing.IssueCoins(realmAddr, ugnots(odd))
	testing.SetOriginSend(ugnots(odd))
	a0, b0, d0 := balance(alice), balance(bob), balance(dave)
	TipWithSupport(cross(cur), id, 7)
	artistPart := int64(odd * 100 / 107)
	uassert.Equal(t, int64(odd)-artistPart, balance(dave)-d0)
	uassert.Equal(t, artistPart, (balance(alice)-a0)+(balance(bob)-b0))
	uassert.Equal(t, int64(0), balance(realmAddr))

	testing.SetOriginSend(ugnots(ugnot))
	uassert.AbortsContains(t, cur, "supportPct", func() { TipWithSupport(cross(cur), id, 51) })
	uassert.AbortsContains(t, cur, "supportPct", func() { TipWithSupport(cross(cur), id, -1) })
	testing.SetOriginSend(ugnots(105_000))
	uassert.AbortsContains(t, cur, "between 0.1", func() { TipWithSupport(cross(cur), id, 10) })
	testing.SetOriginSend(nil)

	feed := ActivityJSON(2)
	urequire.True(t, strings.HasPrefix(feed, `[{"kind":"support"`) || strings.HasPrefix(feed, `[{"kind":"tip"`), feed)
	urequire.True(t, strings.Contains(ActivityJSON(10), `"kind":"publish"`))
}

func TestActivityRing(cur realm, t *testing.T) {
	alice := who("alice")
	for i := 1; i <= 70; i += 35 { // two transactions: a Batch takes 64 ops
		tx := rd()
		for j := i; j < i+35; j++ {
			tx.activity("like", alice, text.Itoa(j), "1", "0")
		}
		testing.SetRealm(testing.NewCodeRealm(self))
		save(cur, tx)
	}
	got := Activities(100)
	uassert.Equal(t, activitySize, len(got))
	uassert.Equal(t, 70, got[0].Track)
	uassert.Equal(t, 7, got[len(got)-1].Track)
	uassert.Equal(t, 3, len(Activities(3)))
	urequire.True(t, strings.HasPrefix(ActivityJSON(1), `[{"kind":"like","by":"`+alice.String()+`","track":70,`))
	uassert.Equal(t, "2026-10", month(1791294000))
	uassert.Equal(t, "2026-11", month(1793900000))
}

func TestNoTreasuryNoSupport(cur realm, t *testing.T) {
	treasuryNow(cur, "")
	urequire.True(t, strings.Contains(SupportJSON(), `"treasury":""`), SupportJSON())
	alice, aid := artist(cur, "alice")
	carol := who("carol")
	testing.SetRealm(testing.NewUserRealm(alice))
	id := PublishTrack(cross(cur), "Song", 2, "1:40", "CC-BY", "none", "", ipfs, "", "", "", "", "yes")
	verified(cur, aid)
	testing.SetRealm(testing.NewUserRealm(carol))
	testing.IssueCoins(realmAddr, ugnots(11*ugnot))
	testing.SetOriginSend(ugnots(5 * ugnot))
	uassert.AbortsContains(t, cur, "no treasury", func() { SupportGnoRadio(cross(cur)) })
	testing.SetOriginSend(ugnots(11 * ugnot))
	uassert.AbortsContains(t, cur, "no treasury", func() { TipWithSupport(cross(cur), id, 10) })
	TipWithSupport(cross(cur), id, 0) // a plain tip still works: 100% to the artist
	uassert.Equal(t, int64(11*ugnot), balance(alice))
	testing.SetOriginSend(nil)
	treasuryTo(cur) // the store is shared with the other tests
}

func TestCuratedLicenses(t *testing.T) {
	for _, ok := range []string{"CC0", "CC-BY-4.0", "CC BY-SA 3.0", "CC-BY-NC-4.0", "cc-by-nc-sa-2.5", "CC-BY-NC-3.0-DE"} {
		uassert.True(t, curatedLicense(ok) != "", ok)
	}
	for _, no := range []string{"CC-BY-ND-4.0", "CC-BY-NC-ND-4.0", "ALL-RIGHTS-RESERVED", "CC-BY-NC-9.9", "CC-BY-NC-", ""} {
		uassert.Equal(t, "", curatedLicense(no), no)
	}
}
