// PKGPATH: gno.land/r/gnoradio/gas
package gas

// Gas and deposit of one CheckInMany of 100 tickets by a door staff wallet,
// on 1 artist with 1 concert and 100 free tickets all presented. Gas counts
// init too: compare with z_gas_v1_noop_many (main minus noop). Storage is
// main's alone.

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
	var list []string
	for id := 1; id <= 100; id++ {
		list = append(list, strconv.Itoa(id)+":4821")
	}
	testing.SetRealm(testing.NewUserRealm(staff))
	println(tickets.CheckInMany(cross(cur), 1, strings.Join(list, ",")) != "")
}

// Gas:
// 785279842

// Storage:
// gno.land/r/gnoradio/catalog/v1: 0
// gno.land/r/gnoradio/data: 2413
// gno.land/r/gnoradio/gas: 0
// gno.land/r/gnoradio/tickets/nft: 0
// gno.land/r/gnoradio/tickets/v1: 0

// Output:
// true
