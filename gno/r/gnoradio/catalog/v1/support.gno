package catalog

import (
	"chain"
	"chain/banker"
	"strings"
	"time"

	"gno.land/p/gnoradio/role/v0"
	"gno.land/p/gnoradio/store/v0"
	"gno.land/p/gnoradio/text/v0"
	"gno.land/r/gnoradio/data"
)

// GnoRadio's own funding, always on top of what artists receive and always
// visible on-chain: direct support and the optional share added to a tip.
// Every coin is forwarded to the treasury in the same transaction.

// SupportGnoRadio sends the attached ugnot to the GnoRadio treasury.
func SupportGnoRadio(cur realm) {
	caller := userCaller(cur)
	amt := paid()
	if amt < minTip || amt > maxTip {
		panic("catalog: support is between 0.1 and 1000000 GNOT")
	}
	t := rd()
	if treasury(t) == "" {
		panic("catalog: no treasury is set, GnoRadio takes no support")
	}
	bk := banker.NewBanker(banker.BankerTypeRealmSend, cur)
	bk.SendCoins(cur.Address(), treasury(t), chain.Coins{{Denom: denom, Amount: amt}})
	recordSupport(t, caller, amt)
	save(cur, t)
	emitEvent("Supported", "by", caller.String(), "amount", text.Itoa64(amt))
}

// SetTreasury changes where GnoRadio's support goes; "" (the default) takes
// none. The change is public for claimDelay, then takes over by itself;
// another SetTreasury replaces it and restarts the clock, CancelTreasury
// drops it. Admin only.
func SetTreasury(cur realm, to address) {
	onlyAdmin(cur)
	if to != "" && !role.Canonical(to) { // "" switches support off
		panic("catalog: invalid address")
	}
	if data.IsGnoRadio(to) {
		panic("catalog: the treasury cannot be a GnoRadio realm")
	}
	t := rd()
	from, _, _ := pending(t.val(cConfig, "treasury"))
	at := text.Itoa64(now() + claimDelay)
	t.set(cConfig, "treasury", from+" "+to.String()+" "+at)
	save(cur, t)
	emitEvent("TreasuryChanging", "from", from, "to", to.String(), "at", at)
}

// CancelTreasury drops a treasury change not yet in force. The admin or the
// data realm's guardian.
func CancelTreasury(cur realm) {
	if g := data.Guardian(); g != "" && cur.Previous().Address() == g {
		noPayment()
	} else {
		onlyAdmin(cur)
	}
	t := rd()
	in, to, at := pending(t.val(cConfig, "treasury"))
	if at == 0 {
		panic("catalog: no treasury change pending")
	}
	t.set(cConfig, "treasury", in)
	save(cur, t)
	emitEvent("TreasuryChangeCancelled", "to", to)
}

// pending reads a setting the admin changes in public: "<in force>" or
// "<in force> <next> <at>", next taking over at at by itself (no value
// holds a space). It returns the value in force now, and the change on its
// way ("", 0 if none).
func pending(v string) (in, next string, at int64) {
	in, rest, ok := strings.Cut(v, " ")
	if !ok {
		return v, "", 0
	}
	next, ats, _ := strings.Cut(rest, " ")
	if at = text.Atoi64(ats); now() >= at {
		return next, "", 0
	}
	return in, next, at
}

// SetMonthlyGoal sets the monthly support goal shown in the app (ugnot). Admin only.
func SetMonthlyGoal(cur realm, ugnot int64) {
	onlyAdmin(cur)
	if ugnot < 0 || ugnot > maxTip {
		panic("catalog: goal out of range")
	}
	t := rd()
	t.set(cConfig, "goal", text.Itoa64(ugnot))
	save(cur, t)
	emitEvent("MonthlyGoal", "ugnot", text.Itoa64(ugnot))
}

func treasury(t *tx) address {
	in, _, _ := pending(t.val(cConfig, "treasury"))
	return address(in)
}

// Treasury is where GnoRadio's support goes now ("" none).
func Treasury() address { return treasury(rd()) }

// TreasuryNext is the treasury change on its way and when it takes over
// ("", 0 if none).
func TreasuryNext() (address, int64) {
	_, next, at := pending(rd().val(cConfig, "treasury"))
	return address(next), at
}

// SupportInfo returns GnoRadio's public funding state for this month.
func SupportInfo() (to address, total int64, supporters int, monthTotal, goal int64) {
	t := rd()
	return treasury(t), t.count(mSupport), int(t.count(mSupporters)), text.Atoi64(t.val(cMonthly, month(now()))), text.Atoi64(t.val(cConfig, "goal"))
}

func recordSupport(t *tx, by address, amt int64) {
	t.bump(mSupport, amt)
	s, had := t.get(cSupporters, by.String())
	if !had {
		t.bump(mSupporters, 1)
	}
	total := text.Atoi64(s) + amt
	t.set(cSupporters, by.String(), text.Itoa64(total))
	t.rank(topSupport, by.String(), total, true)
	mo := month(now())
	t.set(cMonthly, mo, text.Itoa64(text.Atoi64(t.val(cMonthly, mo))+amt))
	t.activity("support", by, "0", "0", text.Itoa64(amt))
}

func month(unix int64) string { return time.Unix(unix, 0).UTC().Format("2006-01") }

// Activities returns up to limit entries, newest first.
func Activities(limit int) []Activity {
	limit = store.Limit(limit, activitySize)
	t := rd()
	head := text.Atoi(t.val(cMeta, "head"))
	out := make([]Activity, 0, limit)
	for i := 1; i <= limit; i++ {
		v := t.val(cActivity, store.Pad((head-i+activitySize)%activitySize))
		if v == "" {
			break // the ring is not full yet
		}
		f := store.Fields(v)
		out = append(out, Activity{Kind: f[0], By: address(f[1]), Track: text.Atoi(f[2]), Artist: text.Atoi(f[3]), Amount: text.Atoi64(f[4]), At: text.Atoi64(f[5])})
	}
	return out
}

// ActivityJSON returns the activity feed, newest first (limit <= 64).
func ActivityJSON(limit int) string {
	var b strings.Builder
	b.WriteString("[")
	for i, a := range Activities(limit) {
		if i > 0 {
			b.WriteString(",")
		}
		b.WriteString(`{"kind":` + text.Str(a.Kind) + `,"by":` + text.Str(a.By.String()) + `,"track":` + text.Itoa(a.Track) +
			`,"artist":` + text.Itoa(a.Artist) + `,"amount":` + text.Itoa64(a.Amount) + `,"at":` + text.Itoa64(a.At) + `}`)
	}
	b.WriteString("]")
	return b.String()
}

// SupportJSON returns GnoRadio's public funding state.
func SupportJSON() string {
	to, total, supporters, mt, goal := SupportInfo()
	var b strings.Builder
	next, at := TreasuryNext()
	b.WriteString(`{"treasury":` + text.Str(to.String()) + `,"treasuryNext":` + text.Str(next.String()) + `,"treasuryAt":` + text.Itoa64(at) + `,"total":` + text.Itoa64(total) + `,"supporters":` + text.Itoa(supporters) +
		`,"month":` + text.Str(month(now())) + `,"monthTotal":` + text.Itoa64(mt) + `,"goal":` + text.Itoa64(goal) + `,"top":[`)
	for i, r := range rd().top(topSupport) {
		if i > 0 {
			b.WriteString(",")
		}
		b.WriteString(`{"address":` + text.Str(r.Key) + `,"amount":` + text.Itoa64(r.Value) + `}`)
	}
	b.WriteString(`]}`)
	return b.String()
}
