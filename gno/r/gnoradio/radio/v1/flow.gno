package radio

// Main's flow is a pure function of the clock and the stations: between
// listeners' picks, each UTC hour Main simulcasts one genre station, playing
// what it plays (its own picks included) for the hour, from the end of the
// song that station has on air at the hour (station.gno relayUntil). The hour's
// genre follows an energy curve over the day: from Ambient at 02:00 it rises
// one genre an hour through all twenty, to Metal & Punk at 21:00, then falls
// back through House, Electronica, Lo-fi and Jazz overnight, so every genre
// airs on Main each day. A genre with no live track gives way to the nearest
// one on the energy line that has one. Reads compute it and nothing is
// written, so it never runs dry and costs GnoRadio nothing: no Sync, robot or
// keeper.

// energy orders every genre from calm to intense.
var energy = [NumGenres]int{
	3,  // Ambient
	16, // Cinematic & Classical
	15, // Folk & Acoustic
	14, // Jazz & Blues
	8,  // Lo-fi Beats
	10, // R&B & Soul
	19, // Reggae & Dub
	17, // World
	18, // Latin
	20, // Funk & Disco
	13, // Pop
	9,  // Hip-hop & Rap
	11, // Rock & Indie
	2,  // Synthwave
	1,  // Electronica
	5,  // House
	4,  // Techno
	7,  // Dubstep & Trap
	6,  // Drum & Bass
	12, // Metal & Punk
}

// dayFlow is the position on the energy line Main targets in each UTC hour.
var dayFlow = [24]int{4, 3, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 15, 14}

// hourGenre is the genre Main relays at ts: the hour's genre on the energy
// line, or the nearest one with a live track, the calmer one first on a tie
// (0: none).
func hourGenre(t *tx, ts int64) int {
	i := dayFlow[ts/3600%24]
	for k := 0; k < 2*NumGenres; k++ {
		if j := i + (k+1)/2*(1-2*(k%2)); j >= 0 && j < NumGenres && t.hasLive(energy[j]) {
			return energy[j]
		}
	}
	return 0
}

// HourGenre is the genre of the hour at unix time at (0: none), for pages
// that explain it. Main joins it when the song its station has on air at the
// hour ends.
func HourGenre(at int64) int { return hourGenre(rd(), at) }
