package home

import (
	"strings"
	"testing"

	"gno.land/p/nt/uassert/v0"
)

// The owner change and guardian replacement notices read data.Writers(). A
// data realm with ownerAt, ownerEndorsed and guardianVetoable (this one) gets
// both, dated; an older one (onyx's) times them otherwise and gets neither,
// never a 1970 date.
func TestHandoverNotices(t *testing.T) {
	const to = "g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5"
	now := `{"owner":"g1a","pendingOwner":"` + to + `","ownerAt":1800000000,"ownerEndorsed":false,"guardian":"g1b",` +
		`"pendingGuardian":"","nextGuardian":"` + to + `","guardianAt":1800000000,"guardianVetoable":true,"at":0}`
	out := handovers(now)
	uassert.True(t, strings.Contains(out, "owner may change on Jan 15, 2027"), out)
	uassert.True(t, strings.Contains(out, "guardian changes on Jan 15, 2027"), out)
	uassert.True(t, strings.Contains(out, "the guardian can veto it ("), out)

	old := `{"owner":"g1a","pendingOwner":"` + to + `","guardian":"g1b","pendingGuardian":"","nextGuardian":"` + to +
		`","guardianAt":1800000000,"at":0}`
	uassert.Equal(t, "", handovers(old))
	uassert.False(t, strings.Contains(handovers(`{"pendingOwner":"`+to+`","ownerAt":0}`), "1970"))
}
