// PKGPATH: gno.land/r/test/claims
package claims

// The moderation page lists pending verifications when no report is open
// (the usual case), a moderator's assignment or verification included
// (always delayed); the artist page shows the verification as pending.

import (
	"chain"
	"strconv"
	"strings"
	"testing"

	"gno.land/p/nt/testutils/v0"
	catalog "gno.land/r/gnoradio/catalog/v1"
	home "gno.land/r/gnoradio/home/v1"
)

var admin = chain.PackageAddress("gno.land/r/gnoradio/catalog/v1/dev") // the catalog admin under gno test

func main(cur realm) {
	testing.SetRealm(testing.NewUserRealm(admin))
	aid := catalog.CreateArtist(cross(cur), catalog.OriginCurated, "Handed Over", "", "")
	catalog.AssignArtist(cross(cur), aid, testutils.TestAddress("first"))
	self := testutils.TestAddress("self")
	testing.SetRealm(testing.NewUserRealm(self))
	sid := catalog.RegisterArtist(cross(cur), "Signed Up", "")
	testing.SetRealm(testing.NewUserRealm(admin))
	catalog.Verify(cross(cur), sid, true)
	mp := home.Render("moderation")
	for _, want := range []string{"No open report", "## Pending verifications", "Handed Over", "Signed Up", "checked by the moderator"} {
		if !strings.Contains(mp, want) {
			println("FAIL: missing", want)
		}
	}
	if ap := home.Render("artist/" + strconv.Itoa(sid)); !strings.Contains(ap, "Verification in progress for") || strings.Contains(ap, "✓") {
		println("FAIL: artist page", ap)
	}
	println("ok")
}

// Output:
// ok
