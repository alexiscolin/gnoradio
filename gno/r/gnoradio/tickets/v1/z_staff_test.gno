package tickets

// Runs after z_door_test (clock skips): door staff, batch check-in, and the
// door and cancel rules of hidden, started and cancelled concerts.

import (
	"strings"
	"testing"

	"gno.land/p/gnoradio/text/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/r/gnoradio/tickets/nft"
)

// N2: the artist names door staff per concert (bounded, artist only), and
// staff or artist check tickets in one by one or in batches.
func TestDoorStaff(cur realm, t *testing.T) {
	alice, _ := artist(cur, "Crew Alice")
	bob, _ := artist(cur, "Crew Bob")
	s1, s2, sB := who("staff"), who("staff"), who("staff")
	testing.SetRealm(testing.NewUserRealm(alice))
	ev := CreateEvent(cross(cur), "Staff Night", "Lyon", "", inHours(20), "0", 200)
	other := CreateEvent(cross(cur), "Other Night", "Lyon", "", inHours(20), "0", 10)
	testing.SetRealm(testing.NewUserRealm(bob))
	bobEv := CreateEvent(cross(cur), "Bob Night", "Lyon", "", inHours(20), "0", 10)

	// Naming staff: the concert's artist only, from a wallet, a real wallet address.
	testing.SetRealm(testing.NewUserRealm(bob))
	uassert.AbortsContains(t, cur, "only the concert's artist names", func() { SetDoorStaff(cross(cur), ev, s1, true) })
	SetDoorStaff(cross(cur), bobEv, sB, true)
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/evil/proxy"))
	uassert.AbortsContains(t, cur, "directly from your wallet", func() { SetDoorStaff(cross(cur), ev, s1, true) })
	testing.SetRealm(testing.NewUserRealm(alice))
	for _, bad := range []address{alice, realmAddr, address(strings.ToUpper(s1.String())), "g1invalid"} {
		uassert.AbortsContains(t, cur, "invalid door staff", func() { SetDoorStaff(cross(cur), ev, bad, true) })
	}
	uassert.AbortsContains(t, cur, "unknown concert", func() { SetDoorStaff(cross(cur), EventCount()+1, s1, true) })
	SetDoorStaff(cross(cur), ev, s1, true)
	SetDoorStaff(cross(cur), ev, s1, true) // again: no-op
	SetDoorStaff(cross(cur), other, s2, true)
	for i := 0; i < maxStaff-1; i++ {
		SetDoorStaff(cross(cur), ev, who("crew"), true)
	}
	uassert.Equal(t, maxStaff, len(DoorStaff(ev)))
	uassert.AbortsContains(t, cur, "at most 10 door staff", func() { SetDoorStaff(cross(cur), ev, s2, true) })

	// Guests: carol, dave, erin hold tickets of ev; frank one of other.
	carol, dave, erin, frank := who("carol"), who("dave"), who("erin"), who("frank")
	var tk []int
	for _, w := range []address{carol, dave, erin} {
		testing.SetRealm(testing.NewUserRealm(w))
		tk = append(tk, BuyTicket(cross(cur), ev))
	}
	testing.SetRealm(testing.NewUserRealm(frank))
	otherTk := BuyTicket(cross(cur), other)
	testing.SetRealm(testing.NewUserRealm(dave))
	extra := who("gina")
	testing.SetRealm(testing.NewUserRealm(extra))
	tk = append(tk, BuyTicket(cross(cur), ev))
	TransferTicket(cross(cur), carol, tk[3]) // carol now holds two tickets of ev

	testing.SkipHeights(9 * 720) // the door is open
	testing.SetRealm(testing.NewUserRealm(erin))
	Present(cross(cur), tk[2], "3333")
	testing.SkipHeights(11 * 12) // 11 minutes: erin's Present is stale
	testing.SetRealm(testing.NewUserRealm(carol))
	Present(cross(cur), tk[0], "1111")
	Present(cross(cur), tk[3], "4444")
	testing.SetRealm(testing.NewUserRealm(frank))
	Present(cross(cur), otherTk, "5555")
	testing.SetRealm(testing.NewUserRealm(dave))
	Present(cross(cur), tk[1], "2222")

	// Who checks in: not a stranger, not another concert's staff, not another artist.
	for _, w := range []address{who("stranger"), s2, sB, bob} {
		testing.SetRealm(testing.NewUserRealm(w))
		uassert.AbortsContains(t, cur, "artist or door staff", func() { CheckIn(cross(cur), tk[1], "2222") })
		uassert.AbortsContains(t, cur, "artist or door staff", func() { CheckInMany(cross(cur), ev, text.Itoa(tk[1])+":2222") })
	}
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/evil/proxy"))
	uassert.AbortsContains(t, cur, "directly from your wallet", func() { CheckInMany(cross(cur), ev, text.Itoa(tk[1])+":2222") })

	// A bad list refuses the whole call.
	testing.SetRealm(testing.NewUserRealm(s1))
	one := text.Itoa(tk[1]) + ":2222"
	uassert.AbortsContains(t, cur, "listed twice", func() { CheckInMany(cross(cur), ev, one+","+one) })
	uassert.AbortsContains(t, cur, "4 to 8 digits", func() { CheckInMany(cross(cur), ev, text.Itoa(tk[1])+":22a2") })
	for _, bad := range []string{"", "x:2222", "01:2222", one + ",", "+5:2222"} {
		uassert.AbortsContains(t, cur, "list tickets as", func() { CheckInMany(cross(cur), ev, bad) })
	}
	long := one
	for i := 1; i <= maxBatch; i++ {
		long += "," + text.Itoa(100000+i) + ":1234"
	}
	uassert.AbortsContains(t, cur, "at most 100 tickets", func() { CheckInMany(cross(cur), ev, long) })

	// One staff call: carol's two (fresh) and dave's get in; erin's stale
	// Present, a wrong code, frank's ticket of the other concert and an
	// unknown ticket are skipped and stay as they were.
	got := CheckInMany(cross(cur), ev, text.Itoa(tk[0])+":1111,"+text.Itoa(tk[2])+":3333,"+text.Itoa(tk[3])+":9999,"+
		text.Itoa(otherTk)+":5555,"+one+",99999:1234")
	uassert.Equal(t, `{"in":[`+text.Itoa(tk[0])+`,`+text.Itoa(tk[1])+`],"skipped":[`+text.Itoa(tk[2])+`,`+text.Itoa(tk[3])+`,`+
		text.Itoa(otherTk)+`,99999]}`, got)
	for i, want := range []bool{true, true, false, false} {
		got, _ := TicketInfo(tk[i])
		uassert.Equal(t, want, got.Attended, text.Itoa(i))
	}
	o, _ := TicketInfo(otherTk)
	uassert.False(t, o.Attended)
	uassert.Equal(t, 1, Attended(carol))
	uassert.Equal(t, 1, Attended(dave))
	uassert.Equal(t, int64(0), PresentedAt(tk[0], "1111")) // used up
	uassert.True(t, PresentedAt(otherTk, "5555") > 0)      // untouched
	// Already in: skipped, not counted twice.
	uassert.Equal(t, `{"in":[],"skipped":[`+text.Itoa(tk[0])+`]}`, CheckInMany(cross(cur), ev, text.Itoa(tk[0])+":1111"))
	uassert.Equal(t, 1, Attended(carol))

	// carol's second ticket with the right code, one by one by staff.
	CheckIn(cross(cur), tk[3], "4444")
	uassert.Equal(t, 2, Attended(carol))

	// A removed staff member admits no one; the other concert's staff can.
	testing.SetRealm(testing.NewUserRealm(alice))
	SetDoorStaff(cross(cur), ev, s1, false)
	uassert.Equal(t, maxStaff-1, len(DoorStaff(ev)))
	testing.SetRealm(testing.NewUserRealm(erin))
	Present(cross(cur), tk[2], "3333")
	testing.SetRealm(testing.NewUserRealm(s1))
	uassert.AbortsContains(t, cur, "artist or door staff", func() { CheckIn(cross(cur), tk[2], "3333") })
	testing.SetRealm(testing.NewUserRealm(s2))
	uassert.Equal(t, `{"in":[`+text.Itoa(otherTk)+`],"skipped":[]}`, CheckInMany(cross(cur), other, text.Itoa(otherTk)+":5555"))
	testing.SetRealm(testing.NewUserRealm(alice))
	uassert.Equal(t, `{"in":[`+text.Itoa(tk[2])+`],"skipped":[]}`, CheckInMany(cross(cur), ev, text.Itoa(tk[2])+":3333"))

	// After the door closes, a batch is refused as a whole.
	testing.SkipHeights(24 * 720)
	uassert.AbortsContains(t, cur, "concert is over", func() { CheckInMany(cross(cur), ev, one) })
}

// N3: a hidden concert is only unlisted: its door works and its artist can
// still cancel it. A cancelled concert's door is shut. No cancel once the
// concert started; an attended ticket keeps its stamp. Starts are bounded,
// links must name a real host.
func TestDoorAndCancelRules(cur realm, t *testing.T) {
	alice, aid := artist(cur, "Rules Alice")
	carol, dave := who("carol"), who("dave")
	testing.SetRealm(testing.NewUserRealm(alice))
	uassert.AbortsContains(t, cur, "within 2 years", func() {
		CreateEvent(cross(cur), "Far Night", "Lyon", "", inHours(24*731), "0", 10)
	})
	uassert.AbortsContains(t, cur, "link must", func() {
		CreateEvent(cross(cur), "Phish Night", "Lyon", "https://gno.land@evil.example/x", inHours(24), "0", 10)
	})
	far := CreateEvent(cross(cur), "Far Night", "Lyon", "https://live.example.org:8443/x", inHours(24*729), "0", 10)
	ev := CreateEvent(cross(cur), "Hidden Night", "Lyon", "", inHours(10), "0", 10)
	testing.SetRealm(testing.NewUserRealm(carol))
	tc := BuyTicket(cross(cur), ev)
	testing.SetRealm(testing.NewUserRealm(dave))
	td := BuyTicket(cross(cur), ev)

	// Hidden by moderation (and its artist hidden too): the door still works.
	testing.SetRealm(testing.NewUserRealm(boss))
	HideEvent(cross(cur), ev, true, "test hide")
	hideArtist(cur, aid, true)
	testing.SetRealm(testing.NewUserRealm(carol))
	Present(cross(cur), tc, "1234")
	testing.SetRealm(testing.NewUserRealm(alice))
	CheckIn(cross(cur), tc, "1234")
	testing.SetRealm(testing.NewUserRealm(dave))
	Present(cross(cur), td, "5678")

	// The artist can cancel it while hidden, before the start, once.
	testing.SetRealm(testing.NewUserRealm(alice))
	CancelEvent(cross(cur), ev)
	uassert.AbortsContains(t, cur, "is cancelled", func() { CancelEvent(cross(cur), ev) })
	uassert.AbortsContains(t, cur, "is cancelled", func() { CheckIn(cross(cur), td, "5678") })
	uassert.AbortsContains(t, cur, "is cancelled", func() { CheckInMany(cross(cur), ev, text.Itoa(td)+":5678") })
	testing.SetRealm(testing.NewUserRealm(dave))
	uassert.AbortsContains(t, cur, "is cancelled", func() { Present(cross(cur), td, "5678") })
	hideArtist(cur, aid, false)
	testing.SetRealm(testing.NewUserRealm(boss))
	HideEvent(cross(cur), ev, false, "")

	// carol was checked in before the cancel: her ticket says so.
	svg := func(id int) string {
		img := TicketSVG(id)
		return decodeURI(t, img[strings.Index(img, "(")+1:len(img)-1], "data:image/svg+xml;base64,")
	}
	uassert.True(t, strings.Contains(svg(tc), "I WAS THERE"))
	uassert.False(t, strings.Contains(svg(tc), "CANCELLED"))
	uassert.True(t, strings.Contains(svg(td), "CANCELLED"))
	uassert.True(t, strings.Contains(nft.TokenMetadata(text.Itoa(tc)), `"value":true}`))

	// Once a concert started, it is no longer cancelled.
	testing.SetRealm(testing.NewUserRealm(alice))
	started := CreateEvent(cross(cur), "Started Night", "Lyon", "", inHours(1), "0", 10)
	testing.SkipHeights(720 + 1)
	uassert.AbortsContains(t, cur, "has started", func() { CancelEvent(cross(cur), started) })
	CancelEvent(cross(cur), far)
}
