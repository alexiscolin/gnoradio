package home

import (
	"chain"
	"strings"
	"testing"
	"time"

	"gno.land/p/nt/testutils/v0"
	"gno.land/p/nt/uassert/v0"
	"gno.land/p/nt/urequire/v0"

	"gno.land/p/gnoradio/text/v0"
	"gno.land/r/gnoradio/catalog/v1"
	"gno.land/r/gnoradio/data"
	"gno.land/r/gnoradio/radio/v1"
	"gno.land/r/gnoradio/tickets/v1"
)

// Bare breadcrumb segments open their list page instead of "Not found".
func TestBreadcrumbAliases(t *testing.T) {
	cases := map[string]string{
		"track": "# Catalog", "artist": "# Artists", "album": "# Albums", "playlist": "# Playlists",
		"station": "# Stations", "event": "# Concerts", "ticket": "# Concerts", "listener": "# Listeners",
	}
	for p, want := range cases {
		uassert.True(t, strings.HasPrefix(Render(p), want), p)
	}
	uassert.Equal(t, 6, strings.Count(nav(""), "]("))
	uassert.True(t, strings.Contains(nav("join"), "**For artists**"))
	uassert.False(t, strings.Contains(Render("charts"), "Charts]("))
}

func TestGnowebPages(cur realm, t *testing.T) {
	fan := testutils.TestAddress("gw_fan")
	singer := testutils.TestAddress("gw_singer")
	testing.SetRealm(testing.NewUserRealm(singer))
	aid := catalog.RegisterArtist(cross(cur), "Gw Singer", "")
	tr := radio.PublishTrack(cross(cur), "Gw Song", 7, "3:30", "cc by", "none", "", ipfs, "", "", "", "", "yes")
	al := catalog.CreateAlbum(cross(cur), aid, "Gw Album", "", "", 2026, text.Itoa(tr))
	verify(cur, aid)
	testing.SetRealm(testing.NewUserRealm(fan))
	catalog.Like(cross(cur), tr)
	catalog.Follow(cross(cur), aid)

	// Genre browsing, with artist names as links.
	g7 := Render("catalog?g=7")
	urequire.True(t, strings.Contains(g7, "# Catalog · "+md(catalog.GenreName(7))), g7)
	urequire.True(t, strings.Contains(g7, "Gw Song"))
	urequire.True(t, strings.Contains(g7, "[Gw Singer]("+page("artist/"+text.Itoa(aid))+")"))
	urequire.False(t, strings.Contains(Render("catalog?g=8"), "Gw Song"))
	uassert.True(t, strings.Contains(genreBrowse(7), page("catalog?g=7")))

	// Track page: undo links, no tip share without a treasury, fingerprints.
	tp := Render("track/" + text.Itoa(tr))
	urequire.True(t, strings.Contains(tp, "func=Unlike"), tp)
	urequire.False(t, strings.Contains(tp, "func=TipWithSupport"), tp) // no treasury by default
	urequire.True(t, strings.Contains(tp, "**Fingerprints.**"))
	urequire.True(t, strings.Contains(Render("artist/"+text.Itoa(aid)), "func=Unfollow"))
	urequire.True(t, strings.Contains(Render("album/"+text.Itoa(al)), "kind=album"))

	// Listener page: likes, follows and the renamed badges section.
	lp := Render("listener/" + fan.String())
	urequire.True(t, strings.Contains(lp, "## Likes"), lp)
	urequire.True(t, strings.Contains(lp, "## Follows"))
	urequire.True(t, strings.Contains(lp, "## Early-listener badges"))
	urequire.True(t, strings.Contains(lp, "Gw Song"))
	urequire.False(t, strings.Contains(lp, "Recent likes"))

	// Home: activity feed, no support block; About: $source links.
	home := Render("")
	urequire.False(t, strings.Contains(home, "Keep GnoRadio on air"), home)
	urequire.False(t, strings.Contains(home, "func=SupportGnoRadio"), home) // no treasury by default
	urequire.True(t, strings.Contains(home, "## Recent activity"))
	urequire.True(t, strings.Contains(home, "liked [Gw Song]"))
	about := Render("about")
	urequire.True(t, strings.Contains(about, "$source&file=social.gno"), about)

	// Verification happens in the app (catalog/verify.gno), never through a report.
	uassert.False(t, strings.Contains(verifyLink(3), "func=Report"))
	uassert.True(t, strings.Contains(strings.ToLower(verifyLink(3)), "verify it"))
	urequire.True(t, strings.Contains(about, "func=Report"), about)
	urequire.False(t, strings.Contains(about, "Contact:"))

	// A hidden track's page says who hid it.
	testing.SetRealm(testing.NewUserRealm(singer))
	catalog.HideOwn(cross(cur), "track", tr, true)
	hp := Render("track/" + text.Itoa(tr))
	uassert.True(t, strings.Contains(hp, "Hidden by the artist"), hp)
	catalog.HideOwn(cross(cur), "track", tr, false)
}

// Past concerts are listed under the upcoming ones.
func TestPastConcerts(cur realm, t *testing.T) {
	host := testutils.TestAddress("gw_host")
	testing.SetRealm(testing.NewUserRealm(host))
	catalog.RegisterArtist(cross(cur), "Gw Host", "")
	start := time.Now().Add(2 * time.Hour).UTC().Format("2006-01-02 15:04")
	tickets.CreateEvent(cross(cur), "Gw Past Show", "Club", "", start, "0", 10)
	urequire.False(t, strings.Contains(strings.SplitN(Render("concerts"), "## Past concerts", 2)[1], "Gw Past Show"))
	testing.SkipHeights(3 * 720) // three hours later
	past := strings.SplitN(Render("concerts"), "## Past concerts", 2)[1]
	urequire.True(t, strings.Contains(past, "Gw Past Show"), past)
}

// The app link is admin-set, validated, and drives "Open in the app" links.
func TestAppURL(cur realm, t *testing.T) {
	uassert.True(t, validAppURL("https://gnoradio.netlify.app"))
	uassert.True(t, validAppURL("https://app.example.org/radio/"))
	uassert.False(t, validAppURL("http://gnoradio.netlify.app"))
	uassert.False(t, validAppURL("https://x.org/?a=1"))
	uassert.False(t, validAppURL("https://x.org/\"onload"))
	uassert.False(t, validAppURL("https://"+strings.Repeat("a", 100)+".org"))

	testing.SetRealm(testing.NewUserRealm(testutils.TestAddress("gw_stranger")))
	uassert.AbortsWithMessage(t, cur, "home: catalog admin only", func() { SetAppURL(cross(cur), "https://evil.example") })

	uassert.Equal(t, "", inApp("track/1", "Open"))
	testing.SetRealm(testing.NewUserRealm(catalog.Admin()))
	uassert.AbortsWithMessage(t, cur, "home: app URL must be https://, at most 100 characters of A-Z a-z 0-9 - . _ ~ / : %", func() { SetAppURL(cross(cur), "https://x.org/(a)") })
	testing.SetOriginSend(chain.Coins{{Denom: "ugnot", Amount: 1}})
	uassert.AbortsWithMessage(t, cur, "home: this action does not take coins", func() { SetAppURL(cross(cur), "https://gnoradio.netlify.app") })
	testing.SetOriginSend(nil)
	SetAppURL(cross(cur), "https://gnoradio.netlify.app")
	at := time.Now().Unix() + appDelay
	uassert.Equal(t, "", inApp("track/1", "Open")) // public for appDelay first
	urequire.True(t, strings.Contains(Render(""), "The app link changes on "+date(at)+"\n> to https://gnoradio.netlify.app"), Render(""))
	testing.SetRealm(testing.NewUserRealm(testutils.TestAddress("gw_stranger")))
	uassert.AbortsWithMessage(t, cur, "home: catalog admin only", func() { CancelAppURL(cross(cur)) })
	testing.SetRealm(testing.NewUserRealm(data.Guardian()))
	CancelAppURL(cross(cur)) // the data guardian vetoes
	uassert.AbortsWithMessage(t, cur, "home: no app URL change pending", func() { CancelAppURL(cross(cur)) })
	uassert.False(t, strings.Contains(Render(""), "The app link changes"))
	testing.SetRealm(testing.NewUserRealm(catalog.Admin()))
	SetAppURL(cross(cur), "https://evil.example")
	testing.SkipHeights(appDelay/5 - 2)
	SetAppURL(cross(cur), "https://gnoradio.netlify.app") // restarts the clock
	testing.SkipHeights(appDelay/5 - 2)
	uassert.Equal(t, "", inApp("track/1", "Open"))
	testing.SkipHeights(3)
	v, _ := data.Get(cConfig, "app") // a later home release reads it there
	uassert.True(t, strings.HasPrefix(v, " https://gnoradio.netlify.app "))
	uassert.Equal(t, "[Open](https://gnoradio.netlify.app/track/1)", inApp("track/1", "Open"))
	urequire.True(t, strings.Contains(Render("track/1"), "https://gnoradio.netlify.app/track/1"))
	urequire.True(t, strings.Contains(Render(""), "**[▶ Listen now](https://gnoradio.netlify.app/)**"))
	testing.SetRealm(testing.NewUserRealm(catalog.Admin()))
	SetAppURL(cross(cur), "")
	urequire.True(t, strings.Contains(Render(""), "> to none (`AppURLNext()`)"))
	CancelAppURL(cross(cur))
	uassert.Equal(t, "[Open](https://gnoradio.netlify.app/track/1)", inApp("track/1", "Open"))
	SetAppURL(cross(cur), "")
	testing.SkipHeights(appDelay/5 + 1)
	uassert.Equal(t, "", inApp("track/1", "Open"))
	// the next test starts its clock afresh: leave nothing pending
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/gnoradio/home/v1"))
	data.Set(cross(cur), cConfig, "app", "")
}

func TestEmptyStates(t *testing.T) {
	if len(catalog.TopFans()) == 0 {
		uassert.True(t, strings.Contains(Render("charts"), "No supporter yet"))
	}
	if catalog.ReportCount() == 0 {
		uassert.True(t, strings.Contains(Render("moderation"), "No open report"))
	}
}

// Audit: cancelled announcements cannot push past concerts off the page:
// they come from the tickets' start-time index, not from a scan of ids.
func TestPastConcertsSurviveCancelSpam(cur realm, t *testing.T) {
	host, spam := testutils.TestAddress("past_host"), testutils.TestAddress("past_spam")
	testing.SetRealm(testing.NewUserRealm(host))
	catalog.RegisterArtist(cross(cur), "Past Host", "")
	tickets.CreateEvent(cross(cur), "Kept Show", "Club", "", time.Now().Add(2*time.Hour).UTC().Format("2006-01-02 15:04"), "0", 10)
	testing.SkipHeights(3 * 720)
	testing.SetRealm(testing.NewUserRealm(spam))
	catalog.RegisterArtist(cross(cur), "Past Spam", "")
	far := time.Now().Add(24 * 365 * time.Hour).UTC().Format("2006-01-02 15:04")
	for i := 0; i < maxPastScan+5; i++ {
		tickets.CancelEvent(cross(cur), tickets.CreateEvent(cross(cur), "Spam "+text.Itoa(i), "Nowhere", "", far, "0", 1))
	}
	past := strings.SplitN(Render("concerts"), "## Past concerts", 2)[1]
	urequire.True(t, strings.Contains(past, "Kept Show"), past)
}

// The banner shows a pending owner change and guardian replacement of the
// data realm with their dates, and whether the guardian can veto.
func TestBannerShowsHandovers(cur realm, t *testing.T) {
	to := testutils.TestAddress("gw_next")
	testing.SetRealm(testing.NewUserRealm(data.Owner()))
	data.Offer(cross(cur), to)
	at := time.Now().Unix() + data.HANDOVER
	page := Render("")
	urequire.True(t, strings.HasPrefix(page, "> [!WARNING] GnoRadio's owner may change on "+date(at)+"\n> "+to.String()+
		" can take the owner role from then; the guardian can veto it"), page)
	data.GuardianReplace(cross(cur), to)
	urequire.True(t, strings.Contains(Render(""), "> [!WARNING] GnoRadio's guardian changes on "+date(at)+"\n> The owner named "+
		to.String()+"; the guardian can veto it"))
	testing.SetRealm(testing.NewUserRealm(data.Guardian()))
	data.Veto(cross(cur), "guardian", to)
	testing.SetRealm(testing.NewUserRealm(data.Owner()))
	data.GuardianReplace(cross(cur), to)
	urequire.True(t, strings.Contains(Render(""), "> [!WARNING] GnoRadio's guardian changes on "+date(time.Now().Unix()+data.SLOW)+
		"\n> The owner named "+to.String()+"; it cannot be vetoed"))
	data.GuardianReplace(cross(cur), "")
	testing.SetRealm(testing.NewUserRealm(data.Guardian()))
	data.Endorse(cross(cur), to)
	urequire.True(t, strings.Contains(Render(""), to.String()+" can take the owner role from then; the guardian endorsed it: only the guardian can still veto it"))
	data.Veto(cross(cur), "owner", to)
	testing.SetRealm(testing.NewUserRealm(data.Owner()))
	data.Offer(cross(cur), chain.PackageAddress("gno.land/r/gnoradio/data"))
	urequire.True(t, strings.HasPrefix(Render(""), "> [!WARNING] GnoRadio's owner may renounce on "+date(time.Now().Unix()+data.HANDOVER)+
		"\n> Releases and pauses would then end for good; the guardian can veto it until then"))
	data.Offer(cross(cur), "")
	uassert.False(t, strings.Contains(Render(""), "[!WARNING]"))
}
