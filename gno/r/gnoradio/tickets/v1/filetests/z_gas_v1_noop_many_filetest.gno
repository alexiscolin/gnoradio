// PKGPATH: gno.land/r/gnoradio/gas
package gas

// The baseline of z_gas_v1_checkinmany: the same seed (1 artist, 1 concert,
// 100 free tickets all presented, one door staff wallet), main does nothing.

import (
	"strconv"
	"strings"
	"testing"
	"time"

	"gno.land/p/nt/testutils/v0"
	catalog "gno.land/r/gnoradio/catalog/v1"
	tickets "gno.land/r/gnoradio/tickets/v1"
)

func fan(i int) address { return testutils.TestAddress("fan" + strconv.Itoa(i)) }

var (
	artist = testutils.TestAddress("artist")
	staff  = testutils.TestAddress("staff")
)

func init(cur realm) {
	testing.SetRealm(testing.NewUserRealm(artist))
	catalog.RegisterArtist(cross(cur), "Seed Artist", "")
	tickets.CreateEvent(cross(cur), "Seed Show", "Seed Club", "", time.Now().Add(6*time.Hour).UTC().Format("2006-01-02 15:04"), "0", 200)
	tickets.SetDoorStaff(cross(cur), 1, staff, true)
	for f := 0; f < 100; f++ {
		testing.SetRealm(testing.NewUserRealm(fan(f)))
		tickets.BuyTicket(cross(cur), 1)
		tickets.Present(cross(cur), f+1, "4821")
	}
}

func main(cur realm) {
	_ = strings.Join
}

// Gas:
// 601891523

// Storage:
// gno.land/r/gnoradio/gas: 0
