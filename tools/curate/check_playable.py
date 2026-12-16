#!/usr/bin/env python3
"""Check that every GnoRadio track plays: the URL the app plays, fetched the way a browser does.

    check_playable.py [launch] [onyx] [mainnet] [--fix] [--curate DIR] [--rpc URL] [--ns NS] [--out DIR] [--sample N] [--allow-unmeasured]
    check_playable.py --selftest

Run it before tools/deploy/import.py: it exits 1 while a track is dead, a listed duration is
off its file (wrong()) or a file's duration cannot be read (unless --allow-unmeasured, once
those files were checked by hand). A station's slot lasts the listed duration whatever the file does, so
a duration listed too long is dead air on the radio, too short cuts the end. --fix (launch only)
writes each such track's measured duration, rounded down (listed()), into the batches and
candidates.json; then run it again.

launch reads tools/curate/{import,pointers,albums}_batch.json; onyx and mainnet read the catalog realm
(rpc.onyx.testnets.gno.land, rpc.gno.land, or --rpc; TracksJSON, ArtistsJSON, AlbumsJSON) over vm/qeval, read-only. Each audio reference is resolved
as app/src/lib/safe.ts mediaURLs does:
  https://…      the URL itself (archive.org);
  ipfs:// ar://  the app's gateways, in order;
  audius:<id>    api.audius.co/v1/tracks/<id>/stream?app_name=GnoRadio;
  jamendo:<id>   the signed `audio` URL from api.jamendo.com/v3.0/tracks (audioformat=mp32), as
                 netlify/refs.ts gets it: needs JAMENDO_CLIENT_ID in the environment.
Then GET with Range: bytes=0-1023, redirects followed. Playable = 200/206, an audio content-type
and a non-empty body. Failures are tried again after a pause: dead twice = dead, else flaky.
Up to 6 requests per host; 429/5xx retried with backoff. Writes results_<set>.csv (every track),
dead_<set>.csv and durations_<set>.csv (real duration vs the catalog's; every file unless --sample)
to --out. The real duration is read from a few KiB of the file (MP3 Xing/Info/VBRI frame count;
Ogg last granule), else from the whole MP3, its frames walked one by one (never size over
bitrate: a VBR file may open on a constant stretch, cover art and tags are not audio), never
from a platform's metadata: archive.org's `length` counts embedded cover art as audio.
Jamendo stream URLs carry the client id: they are never written, only their host.
"""
import tempfile
import argparse
import collections
import concurrent.futures as cf
import base64
import csv
import json
import os
import random
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

UA = "Mozilla/5.0 (compatible; playable-check/1.0)"
PER_HOST = 6
IPFS = ["https://ipfs.io/ipfs/", "https://dweb.link/ipfs/", "https://cloudflare-ipfs.com/ipfs/"]
AUDIO_CT = re.compile(r"^(audio/|application/ogg)")
TOL = 1  # whole seconds a listed duration may differ from listed(file): not worth a transaction

_hosts = collections.defaultdict(lambda: threading.Semaphore(PER_HOST))
_lock = threading.Lock()
retried = collections.Counter()  # host → 429/5xx retries


def get(url, rng="bytes=0-1023", limit=1024, tries=4, timeout=30):
    """GET url (Range rng, redirects followed). Returns (status, content-type, final host, body, total size)."""
    host = urllib.parse.urlsplit(url).hostname
    for i in range(tries):
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*", **({"Range": rng} if rng else {})})
        try:
            with _hosts[host]:
                with urllib.request.urlopen(req, timeout=timeout) as r:
                    body = r.read(limit)
                    cr = r.headers.get("Content-Range", "")
                    total = int(cr.rsplit("/", 1)[1]) if "/" in cr and cr.rsplit("/", 1)[1].isdigit() else int(r.headers.get("Content-Length") or 0)
                    return r.status, r.headers.get("Content-Type", ""), urllib.parse.urlsplit(r.url).hostname, body, total
        except urllib.error.HTTPError as e:
            if (e.code == 429 or e.code >= 500) and i < tries - 1:
                with _lock:
                    retried[host] += 1
                time.sleep(int(e.headers.get("Retry-After") or 0) or 2 ** (i + 1) + random.random())
                continue
            return e.code, e.headers.get("Content-Type", ""), urllib.parse.urlsplit(e.url or url).hostname, b"", 0
        except Exception as e:  # timeout, DNS, TLS, reset
            if i < tries - 1:
                with _lock:
                    retried[host] += 1
                time.sleep(2 ** (i + 1))
                continue
            return 0, "", host, b"", "%s" % type(e).__name__
    raise AssertionError("unreachable")


def get_json(url, tries=4):
    st, _, _, body, _ = get(url, rng=None, limit=50_000_000, tries=tries, timeout=60)
    if st != 200:
        raise RuntimeError("HTTP %s" % st)
    return json.loads(body.decode(), strict=False)


def secs(d):
    """'m:ss', 'h:mm:ss' or seconds → seconds."""
    if isinstance(d, (int, float)):
        return int(d)
    n = 0
    for p in str(d).split(":"):
        n = n * 60 + int(p)
    return n


# ---- catalogs ----

def load_launch(curate):
    ld = lambda f: json.load(open(os.path.join(curate, f)))
    rows, albums = [], []
    for f in ("import_batch.json", "pointers_batch.json"):
        b = ld(f)
        names = {a["key"]: a.get("name") or a["key"] for a in b["artists"]}
        for i, t in enumerate(b["tracks"], 1):
            rows.append(dict(id="%s#%d" % (f.split("_")[0], i), title=t["title"], artist=names.get(t["artist_key"], t["artist_key"]),
                             artist_key=t["artist_key"], audio=t["audio"], duration=secs(t["duration"])))
    by_audio = {r["audio"]: r["id"] for r in rows}
    for a in ld("albums_batch.json")["albums"]:
        albums.append(("%s / %s" % (a["artist"], a["title"]), [by_audio[u] for u in a["audios"] if u in by_audio]))
    return rows, albums


def qeval(rpc, expr):
    q = base64.b64encode(expr.encode()).decode()
    url = '%s/abci_query?path="vm/qeval"&data="%s"' % (rpc, q)
    res = get_json(url.replace('"', "%22"))["result"]["response"]["ResponseBase"]
    if res.get("Error"):
        raise RuntimeError("qeval %s: %s" % (expr, res.get("Log", "")[:200]))
    out = base64.b64decode(res.get("Data") or b"").decode()
    return json.loads(json.loads(out[1:out.rindex(" string)")]))  # ("…json…" string)


RPC = {"onyx": "https://rpc.onyx.testnets.gno.land:443", "mainnet": "https://rpc.gno.land:443"}


def load_onyx(rpc, ns):
    pkg = "gno.land/r/%s/catalog/v1" % ns
    total = qeval(rpc, "%s.TracksJSON(0, 1)" % pkg)["total"]
    tracks = []
    for off in range(0, total, 100):
        tracks += qeval(rpc, "%s.TracksJSON(%d, 100)" % (pkg, off))["tracks"]
    page = lambda what: [x for off in range(0, qeval(rpc, "%s.%sJSON(0, 1)" % (pkg, what))["total"], 100)
                         for x in qeval(rpc, "%s.%sJSON(%d, 100)" % (pkg, what, off))[what.lower()]]
    artists = {a["id"]: a.get("name") or "" for a in page("Artists")}
    rows = [dict(id=str(t["id"]), title=t["title"], artist=t["artistName"] or artists.get(t["artist"], "") or "artist %d" % t["artist"],
                 artist_key=t["artist"], audio=t["audio"], duration=t["duration"]) for t in tracks]
    albums = [("%s / %s" % (artists.get(a.get("artist"), a.get("artist")), a["title"]), [str(i) for i in a.get("tracks") or []]) for a in page("Albums")]
    return rows, albums


# ---- platform metadata (titles of pointers, and why one is gone) ----

def audius_meta(ids):
    out = {}
    for i in range(0, len(ids), 50):
        c = ids[i:i + 50]
        q = "&".join("id=" + urllib.parse.quote(x) for x in c)
        for t in get_json("https://api.audius.co/v1/tracks?%s&app_name=GnoRadio" % q).get("data") or []:
            out[t["id"]] = t
    return out


def jamendo_meta(ids, client):
    out = {}
    for i in range(0, len(ids), 50):
        c = ids[i:i + 50]
        for _ in range(3):  # Jamendo now and then answers "success" with no results (netlify/refs.ts)
            try:
                j = get_json("https://api.jamendo.com/v3.0/tracks/?client_id=%s&format=json&limit=50&audioformat=mp32&id=%s" % (client, "+".join(c)))
            except Exception:
                j = {}
            if j.get("headers", {}).get("status") == "success" and j.get("results"):
                break
        else:
            raise RuntimeError("jamendo api failed on a chunk")  # never echo the URL: it holds the client id
        for t in j["results"]:
            out[str(t["id"])] = t
    return out


def kind(audio):
    return "audius" if audio.startswith("audius:") else "jamendo" if audio.startswith("jamendo:") else \
        "ipfs" if audio.startswith("ipfs://") else "arweave" if audio.startswith("ar://") else \
        urllib.parse.urlsplit(audio).hostname or "?"


def media_urls(audio, meta):
    """The URLs the app plays for audio, best first (app/src/lib/safe.ts mediaURLs)."""
    if audio.startswith("ipfs://"):
        return [g + audio[7:] for g in IPFS]
    if audio.startswith("ar://"):
        return ["https://arweave.net/" + audio[5:]]
    if audio.startswith("audius:"):
        return ["https://api.audius.co/v1/tracks/%s/stream?app_name=GnoRadio" % urllib.parse.quote(audio[7:])]
    if audio.startswith("jamendo:"):
        a = (meta.get(audio) or {}).get("audio") or ""
        return [a] if re.match(r"^https://([^/?#@]+\.)?jamendo\.com(:\d+)?/", a) else []
    return [audio] if audio.startswith("https://") else []


def meta_reason(audio, m):
    """Why the platform says a pointer is gone, or ''."""
    if audio.startswith("audius:"):
        if m is None:
            return "audius: unknown id (deleted or taken down)"
        flags = [k for k in ("is_delete", "is_unlisted", "is_stream_gated") if m.get(k)]
        if m.get("stream_conditions"):
            flags.append("stream_conditions")
        if m.get("is_streamable") is False:
            flags.append("not streamable")
        if m.get("is_available") is False:
            flags.append("not available")
        return ("audius: " + ", ".join(flags)) if flags else ""
    if audio.startswith("jamendo:"):
        if m is None:
            return "jamendo: unknown id (removed)"
        return "" if m.get("audio") else "jamendo: no stream URL"
    return ""


def probe(urls):
    """Try each URL like the player (next gateway on error). Returns the last attempt's result dict."""
    r = dict(status="", ctype="", host="", ok=False, why="no playable source", url="", total=0, head=b"")
    for u in urls:
        st, ct, host, body, total = get(u)
        ok = st in (200, 206) and bool(AUDIO_CT.match(ct)) and len(body) > 0
        why = "" if ok else ("network: %s" % total if st == 0 else "HTTP %s" % st if st not in (200, 206)
                              else "content-type %s" % (ct or "none") if not AUDIO_CT.match(ct) else "empty body")
        r = dict(status=st, ctype=ct, host=host or "", ok=ok, why=why, url=u, total=total if isinstance(total, int) else 0, head=body)
        if ok:
            break
    return r


def archive_reason(url):
    """For a dead archive.org file: is the item gone, darkened, restricted, or only the file missing?"""
    m = re.match(r"^https://archive\.org/download/([^/]+)/(.+)$", url)
    if not m:
        return ""
    try:
        md = get_json("https://archive.org/metadata/%s" % m.group(1), tries=3)
    except Exception:
        return "archive: metadata unreadable"
    if not md:
        return "archive: item gone"
    if md.get("is_dark"):
        return "archive: item darkened"
    meta = md.get("metadata") or {}
    if meta.get("access-restricted-item") in ("true", True):
        return "archive: access-restricted item"
    name = urllib.parse.unquote(m.group(2))
    if name not in {f.get("name") for f in md.get("files") or []}:
        return "archive: file not in item"
    return ""


# ---- real duration from the first and last bytes ----

BITRATES = {1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
            2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]}
RATES = {3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000]}


def frame_header(buf, i):
    """(version, sample rate, bitrate, frame bytes) of an MPEG layer III frame header at buf[i], else None."""
    if i + 4 > len(buf) or buf[i] != 0xFF or buf[i + 1] & 0xE0 != 0xE0:
        return None
    ver, layer, bri, sri = (buf[i + 1] >> 3) & 3, (buf[i + 1] >> 1) & 3, buf[i + 2] >> 4, (buf[i + 2] >> 2) & 3
    if ver == 1 or layer != 1 or bri in (0, 15) or sri == 3:
        return None
    sr, br = RATES[ver][sri], BITRATES[1 if ver == 3 else 2][bri] * 1000
    return ver, sr, br, (144 if ver == 3 else 72) * br // sr + ((buf[i + 2] >> 1) & 1)


def mp3_duration(buf, start, total):
    """Seconds of an MPEG layer III stream: frame count from a Xing/Info/VBRI header, else its frames
    walked one by one when buf holds the rest of the file (start + len(buf) == total), trailing tags
    excluded; else None. buf holds bytes from offset start of the file; total is the file size. A
    header counts only when the next frame's follows it in buf (a stray 0xFFE in a tag is not one).
    Size over bitrate is no duration: a VBR file without a frame-count header may open on a constant
    stretch (1037 s for 220 s), and a tag after the audio is not audio (293.8 s for 200 s)."""
    for i in range(min(len(buf) - 4, 8192)):
        h = frame_header(buf, i)
        if not h:
            continue
        ver, sr, _, n = h
        nxt = frame_header(buf, i + n)
        if i + n + 4 <= len(buf) and not (nxt and nxt[:2] == (ver, sr)):
            continue
        spf = 1152 if ver == 3 else 576
        frame = buf[i:i + 200]
        for tag in (b"Xing", b"Info"):
            k = frame.find(tag)
            if k > 0 and frame[k + 7] & 1:
                return int.from_bytes(frame[k + 8:k + 12], "big") * spf / sr
        if frame[36:40] == b"VBRI":
            return int.from_bytes(frame[50:54], "big") * spf / sr
        if start + len(buf) < total:
            return None
        end, j, frames = len(buf) - tail_tags(buf), i, 0
        while (f := frame_header(buf, j)) and f[:2] == (ver, sr) and j + f[3] <= end:
            j, frames = j + f[3], frames + 1
        # walked to the end (but for a cut last frame, 1441 bytes at most) or to a tag (one without
        # a footer, after a cut frame, ...): else damage or junk stopped it, and the rest is unknown
        rest = buf[j:end]
        return frames * spf / sr if frames and (len(rest) < 1441 or rest.startswith((b"TAG", b"APETAGEX", b"LYRICSBEGIN", b"ID3"))) else None
    return None


def tail_tags(b):
    """Bytes of the tags at the end of an MP3 file, which are not audio: ID3v1, APEv2, Lyrics3 v2."""
    n = 0
    while True:
        e = len(b) - n
        if e >= 128 and b[e - 128:e - 125] == b"TAG":
            n += 128
        elif e >= 32 and b[e - 32:e - 24] == b"APETAGEX":  # footer: size (with it, not the header), flags
            n += int.from_bytes(b[e - 20:e - 16], "little") + (32 if b[e - 9] & 0x80 else 0)
        elif e >= 15 and b[e - 9:e] == b"LYRICS200" and b[e - 15:e - 9].isdigit():
            n += int(b[e - 15:e - 9]) + 15
        else:
            return min(n, len(b))


def id3_size(head):
    if head[:3] != b"ID3" or len(head) < 10:
        return 0
    s = head[6:10]
    return 10 + (s[0] << 21 | s[1] << 14 | s[2] << 7 | s[3]) + (10 if head[5] & 0x10 else 0)


def ogg_duration(head, tail):
    """Seconds of an Ogg Vorbis/Opus file: the last page's granule over the rate."""
    k = tail.rfind(b"OggS")
    if k < 0 or len(tail) < k + 14:
        return None
    granule = int.from_bytes(tail[k + 6:k + 14], "little")
    v = head.find(b"\x01vorbis")
    if v >= 0:
        return granule / int.from_bytes(head[v + 12:v + 16], "little")
    o = head.find(b"OpusHead")
    if o >= 0:
        return (granule - int.from_bytes(head[o + 10:o + 12], "little")) / 48000
    return None


def file_duration(head, tail, total):
    """Seconds of a whole file of total bytes from its first bytes (an MP3 without a frame-count header
    is timed only when head is the whole file) and its last 64 KiB (Ogg only); curate.py hash measures
    each file it downloads with it."""
    try:
        if head[:4] == b"OggS":
            return ogg_duration(head, tail)
        start = id3_size(head)
        return mp3_duration(head[start:], start, total)
    except (IndexError, ZeroDivisionError):  # neither MP3 nor Ogg (a cover image, say)
        return None


def real_duration(r):
    """Real length of a probed file (r from probe), as cheaply as possible: a few KiB."""
    head, total, url = r["head"], r["total"], r["url"]
    if not total:
        return None
    if head[:4] == b"OggS":
        st, _, _, tail, _ = get(url, rng="bytes=-65536", limit=65536)
        return ogg_duration(head, tail) if st in (200, 206) else None
    start, buf = id3_size(head), head
    if start or len(head) < 1024:
        st, _, _, buf, _ = get(url, rng="bytes=%d-%d" % (start, start + 8191), limit=8192)
        if st not in (200, 206):
            return None
    d = mp3_duration(buf, start, total)
    if d is None and start + len(buf) < total:  # no frame-count header: the whole file, walked
        st, _, _, buf, _ = get(url, rng=None, limit=total, timeout=120)
        d = mp3_duration(buf[start:], start, total) if st == 200 else None
    return d


def listed(real):
    """The duration to list for a file of real seconds: whole seconds, rounded down. The station
    hands over at the slot's end: a slot longer than its file is dead air for every listener (plus
    the next file's load), one shorter cuts the last fraction of a second, which is the fade-out
    or the encoder's padding."""
    return int(real)


def wrong(sec, real):
    """Whether a listed duration of sec is wrong for a file of real seconds: more than TOL from
    listed(real). Kept, a slot outlasts its file by 1 s at most, and cuts less than 2 s of it."""
    return abs(sec - listed(real)) > TOL


def clock(sec):
    return "%d:%02d" % (sec // 60, sec % 60)


def save(path, data):
    """Write JSON as curate.py does (indent 1, UTF-8), atomically."""
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(path + ".tmp", path)


def fix(curate, real):
    """Rewrite the listed duration of every batch track whose file it is wrong() for (and of
    its candidates.json row, which `curate.py batch` would copy back). real: audio → seconds.
    Returns {audio: (old seconds, new seconds)}."""
    changed = {}
    for f in ("import_batch.json", "pointers_batch.json"):
        path = os.path.join(curate, f)
        b = json.load(open(path, encoding="utf-8"))
        for t in b["tracks"]:
            d = real.get(t["audio"])
            if d and wrong(secs(t["duration"]), d):
                changed[t["audio"]] = (secs(t["duration"]), listed(d))
                t["duration"] = clock(listed(d))
        if any(t["audio"] in changed for t in b["tracks"]):
            save(path, b)
    path = os.path.join(curate, "candidates.json")
    cands = json.load(open(path, encoding="utf-8")) if os.path.exists(path) else []
    hit = [c for c in cands if (c.get("mirror_audio") or c["audio"]) in changed]
    for c in hit:
        a = c.get("mirror_audio") or c["audio"]
        c["duration"], c["seconds"] = clock(changed[a][1]), round(real[a], 1)
    if hit:
        save(path, cands)
    return changed


# ---- run ----

def check(rows, client, pause):
    refs = sorted({r["audio"] for r in rows})
    meta = {}
    au = [a[7:] for a in refs if a.startswith("audius:")]
    ja = [a[8:] for a in refs if a.startswith("jamendo:")]
    if au:
        m = audius_meta(au)
        meta.update({"audius:" + i: m.get(i) for i in au})
    if ja:
        if not client:
            sys.exit("JAMENDO_CLIENT_ID is not set: Jamendo pointers cannot be resolved")
        m = jamendo_meta(ja, client)
        meta.update({"jamendo:" + i: m.get(i) for i in ja})
    print("meta: %d audius, %d jamendo; probing %d files" % (len(au), len(ja), len(refs)), file=sys.stderr)

    def one(a):
        return a, probe(media_urls(a, meta))

    with cf.ThreadPoolExecutor(48) as ex:
        res = dict(ex.map(one, refs))
    bad = [a for a, r in res.items() if not r["ok"]]
    print("first pass: %d failed; again in %ds" % (len(bad), pause), file=sys.stderr)
    time.sleep(pause if bad else 0)
    if bad and any(a.startswith("jamendo:") for a in bad):  # the player refetches an expired signed URL once
        m = jamendo_meta([a[8:] for a in bad if a.startswith("jamendo:")], client)
        meta.update({"jamendo:" + i[8:]: m.get(i[8:]) for i in bad if i.startswith("jamendo:")})
    with cf.ThreadPoolExecutor(48) as ex:
        again = dict(ex.map(one, bad))
    for a, r in again.items():
        r["flaky"] = r["ok"]
        if r["ok"]:
            res[a] = r
        else:
            mr = meta_reason(a, meta.get(a))
            ar = archive_reason(r["url"] or a) if "archive.org" in a else ""
            r["why"] = "; ".join(x for x in (mr, ar, r["why"]) if x)
            res[a] = r
    return res, meta


def source(audio):
    k = kind(audio)
    return "archive" if k.endswith("archive.org") else k


def report(name, rows, albums, res, meta, out, sample):
    for r in rows:
        m = meta.get(r["audio"]) or {}
        if not r["title"]:
            r["title"] = m.get("title") or m.get("name") or ""
        if r["artist"].startswith(("audius-artist:", "jamendo-artist:", "artist ")) or not r["artist"]:
            r["artist"] = (m.get("user") or {}).get("name") or m.get("artist_name") or r["artist"]
    safe_url = lambda a, p: a if a.startswith(("audius:", "jamendo:")) else p["url"] or a
    cols = ["id", "source", "title", "artist", "url_kind", "status", "content_type", "final_host", "result", "reason", "url"]
    dead = []
    with open(os.path.join(out, "results_%s.csv" % name), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(cols)
        for r in rows:
            p = res[r["audio"]]
            result = "flaky" if p.get("flaky") else "playable" if p["ok"] else "dead"
            row = [r["id"], source(r["audio"]), r["title"], r["artist"], kind(r["audio"]), p["status"], p["ctype"], p["host"], result, p["why"], safe_url(r["audio"], p)]
            w.writerow(row)
            if result == "dead":
                dead.append(row)
    with open(os.path.join(out, "dead_%s.csv" % name), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["id", "source", "title", "artist", "url_kind", "status", "reason"])
        w.writerows([x[0], x[1], x[2], x[3], x[4], x[5], x[9]] for x in dead)

    s = collections.defaultdict(collections.Counter)
    for r in rows:
        p = res[r["audio"]]
        s[source(r["audio"])]["checked"] += 1
        s[source(r["audio"])]["flaky" if p.get("flaky") else "playable" if p["ok"] else "dead"] += 1
    print("\n== %s ==" % name)
    for k, c in sorted(s.items()):
        print("  %-8s checked %5d  playable %5d  dead %4d  flaky %3d" % (k, c["checked"], c["playable"], c["dead"], c["flaky"]))
    reasons = collections.Counter((x[1], re.sub(r"network: .*", "network error", x[9])) for x in dead)
    for (src, why), n in reasons.most_common():
        print("  dead %-8s %4d  %s" % (src, n, why))
    ok = {r["id"] for r in rows if res[r["audio"]]["ok"]}
    by_artist = collections.defaultdict(list)
    for r in rows:
        by_artist[(source(r["audio"]), r["artist_key"])].append(r["id"] in ok)
    hit = [k for k, v in by_artist.items() if not all(v)]
    zero = [k for k, v in by_artist.items() if not any(v)]
    print("  artists: %d with a dead track, %d with none playable (%s)" % (len(hit), len(zero), dict(collections.Counter(k[0] for k in zero))))
    a_hit = [a for a, ids in albums if any(i not in ok for i in ids)]
    a_zero = [a for a, ids in albums if ids and not any(i in ok for i in ids)]
    print("  albums: %d of %d with a dead track, %d with none playable" % (len(a_hit), len(albums), len(a_zero)))

    # durations: the catalog's vs the platform's (all pointers) and vs the file's (every file, or a sample per source)
    found, off, unmeasured = {}, 0, 0
    with open(os.path.join(out, "durations_%s.csv" % name), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["id", "source", "audio", "catalog_s", "platform_s", "file_s", "diff_s"])
        rng = random.Random(1)
        for src in sorted(s):
            pool = [r for r in rows if source(r["audio"]) == src and r["id"] in ok]
            pick = rng.sample(pool, min(sample, len(pool))) if sample else pool
            with cf.ThreadPoolExecutor(12) as ex:
                real = list(ex.map(lambda r: _cached_duration(res[r["audio"]]), pick))
            diffs, nwrong = [], 0
            for r, d in zip(pick, real):
                m = meta.get(r["audio"]) or {}
                pd = m.get("duration")
                w.writerow([r["id"], src, r["audio"], r["duration"], pd if pd is not None else "", "%.1f" % d if d else "", "%.1f" % (d - r["duration"]) if d else ""])
                if d:
                    diffs.append(d - r["duration"])
                    found[r["audio"]] = d
                    nwrong += wrong(r["duration"], d)
            off += nwrong
            if len(diffs) < len(pick):
                unmeasured += len(pick) - len(diffs)
                print("  duration %-8s %d files unmeasured (no MPEG/Ogg header read): their listed duration is unchecked" % (src, len(pick) - len(diffs)))
            plat = [int(m["duration"]) - r["duration"] for r in rows if source(r["audio"]) == src
                    for m in [meta.get(r["audio"]) or {}] if m.get("duration") not in (None, "")]
            if diffs:
                ad = sorted(abs(x) for x in diffs)
                print("  duration %-8s file vs catalog, n=%d: median |diff| %.1fs, wrong %d, >10s %d, >60s %d, file longer %d / shorter %d (>1s)" % (
                    src, len(diffs), ad[len(ad) // 2], nwrong, sum(x > 10 for x in ad), sum(x > 60 for x in ad),
                    sum(x > 1 for x in diffs), sum(x < -1 for x in diffs)))
            if plat:
                print("  duration %-8s platform vs catalog, n=%d: |diff|>2s %d, >10s %d" % (src, len(plat), sum(abs(x) > 2 for x in plat), sum(abs(x) > 10 for x in plat)))
    return len(dead), off, unmeasured, found


def _cached_duration(r):
    """real_duration once per file, though launch and onyx share them."""
    if "real" not in r:
        r["real"] = real_duration(r)
    return r["real"]


def selftest():
    # 128 and 320 kbps 44.1 kHz MPEG1 L3 frames (417 and 1044 bytes), 1152 samples each. Without a
    # frame-count header only the whole file is timed, frame by frame: not 1 MB at 128 kbps, 62.5 s
    f128, f320 = bytes([0xFF, 0xFB, 0x90, 0x00]) + bytes(413), bytes([0xFF, 0xFB, 0xE0, 0x00]) + bytes(1040)
    sec = lambda frames: frames * 1152 / 44100
    assert mp3_duration(f128 * 3, 0, 1_000_000) is None and abs(mp3_duration(f128 * 150, 0, 150 * 417) - sec(150)) < 0.01
    # VBR without a header, opening on a constant stretch: not size over the first bitrate (1037 s for 220 s)
    vbr = f128 * 20 + f320 * 200
    assert mp3_duration(vbr[:8192], 0, len(vbr)) is None and abs(mp3_duration(vbr, 0, len(vbr)) - sec(220)) < 0.01
    # tags after the audio are not audio (293.8 s for 200 s), even with frame-like cover art in them:
    # APEv2 with a header, or a footer only, Lyrics3 v2, ID3v1; unknown bytes after it: not timed
    pic = bytes([0xFF, 0xFB, 0xE0, 0x00]) + bytes(5000)
    ape = lambda flags: b"APETAGEX" + (2000).to_bytes(4, "little") + (len(pic) + 32).to_bytes(4, "little") + bytes(4) + flags.to_bytes(4, "little") + bytes(8)
    lyr = b"LYRICSBEGIN" + b"IND00002" + b"11"
    for tags in (ape(0xA0000000) + pic + ape(0x80000000), pic + ape(0) + lyr + b"%06dLYRICS200" % len(lyr) + b"TAG" + bytes(125)):
        assert tail_tags(f320 + tags) == len(tags) and abs(mp3_duration(f320 * 100 + tags, 0, 104_400 + len(tags)) - sec(100)) < 0.01
    assert mp3_duration(f320 * 100 + bytes(5000), 0, 109_400) is None
    hdr = bytes([0xFF, 0xFB, 0x90, 0x00]) + bytes(196)
    # with a Xing header: 1000 frames × 1152 / 44100
    x = bytearray(hdr)
    x[36:48] = b"Xing" + (1).to_bytes(4, "big") + (1000).to_bytes(4, "big")
    assert abs(mp3_duration(bytes(x), 0, 1) - 1000 * 1152 / 44100) < 0.01
    assert id3_size(b"ID3\x04\x00\x00\x00\x00\x02\x01") == 10 + 257
    # a stray MPEG 2.5 header in the junk before the stream is skipped (archive.org's
    # 30RichardWilmer-ClimbingTheWalls11Mix.mp3 timed 641 s instead of 256.6 s)
    stray = bytes([0xFF, 0xE3, 0xC4, 0x00]) + bytes(20)
    assert abs(mp3_duration(stray + f320 * 100, 0, 24 + 104_400) - sec(100)) < 0.01
    head = b"OggS" + bytes(24) + b"\x01vorbis" + bytes(5) + (44100).to_bytes(4, "little")
    tail = b"junkOggS\x00\x04" + (441000).to_bytes(8, "little")
    assert ogg_duration(head, tail) == 10.0
    assert secs("1:49") == 109 and secs("1:00:01") == 3601
    assert media_urls("audius:abc", {}) == ["https://api.audius.co/v1/tracks/abc/stream?app_name=GnoRadio"]
    assert media_urls("jamendo:1", {"jamendo:1": {"audio": "https://evil.com/x"}}) == []
    # a 320 kbps file behind a 1 MB ID3 tag (cover art): the art is not audio
    art = b"ID3\x04\x00\x00" + bytes([0x00, 0x3D, 0x04, 0x36]) + bytes(999_990)
    assert id3_size(art) == 1_000_000
    assert abs(file_duration(art + f320 * 3828, b"", 1_000_000 + 3828 * 1044) - sec(3828)) < 0.01  # 100 s, not 125 s
    assert file_duration(art + f320 * 3828, b"", 9_000_000) is None  # not the whole file
    assert file_duration(head, tail, 1) == 10.0
    assert file_duration(b"OggS" + bytes(60), tail, 1) is None and file_duration(b"\x89PNG" + bytes(9000), b"", 9004) is None
    assert listed(144.8) == 144 and listed(145.0) == 145 and clock(144) == "2:24"
    assert not wrong(194, 193.5) and not wrong(262, 263.03) and wrong(179, 144.8) and wrong(196, 194.05)
    # --fix: only a wrong duration changes, in the batch and in candidates.json
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        tracks = [{"audio": "https://a/1.mp3", "duration": "2:59"}, {"audio": "https://a/2.mp3", "duration": "3:14"}]
        save(os.path.join(d, "import_batch.json"), {"tracks": tracks})
        save(os.path.join(d, "pointers_batch.json"), {"tracks": [{"audio": "jamendo:9", "duration": "4:22"}]})
        save(os.path.join(d, "candidates.json"), [{"audio": "https://a/1.mp3", "duration": "2:59", "seconds": 179.3}])
        got = fix(d, {"https://a/1.mp3": 144.8, "https://a/2.mp3": 193.5, "jamendo:9": 252.8})
        assert got == {"https://a/1.mp3": (179, 144), "jamendo:9": (262, 252)}, got
        ld = lambda f: json.load(open(os.path.join(d, f)))
        assert [t["duration"] for t in ld("import_batch.json")["tracks"]] == ["2:24", "3:14"]
        assert ld("pointers_batch.json")["tracks"][0]["duration"] == "4:12"
        assert ld("candidates.json") == [{"audio": "https://a/1.mp3", "duration": "2:24", "seconds": 144.8}]
        assert fix(d, {"https://a/1.mp3": 144.8}) == {}  # fixed: nothing more to do
    # curate.py hash lists the duration of the file it downloads (here the 1 MB cover + 100 s above)
    import contextlib
    import io
    import curate

    class Body(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *_):
            return None
    real_open, urllib.request.urlopen = urllib.request.urlopen, lambda req, timeout=0: Body(art + f320 * 3828)
    try:
        _, size, got = curate.digest_url("https://archive.org/download/x/a.mp3", {})
    finally:
        urllib.request.urlopen = real_open
    assert size == 1_000_000 + 3828 * 1044 and abs(got - sec(3828)) < 0.01, got
    # a file whose duration cannot be read fails the run, unless --allow-unmeasured says it was checked
    g = globals()
    saved = g["load_launch"], g["check"], g["load_onyx"]
    row = {"id": 1, "audio": "https://a/1.mp3", "title": "T", "artist": "A", "artist_key": "a", "duration": 100}
    probed = {"ok": True, "status": 206, "ctype": "audio/mpeg", "host": "a", "why": "", "url": row["audio"]}
    g["load_launch"] = lambda curate: ([dict(row)], [])
    try:
        with tempfile.TemporaryDirectory() as d, contextlib.redirect_stdout(io.StringIO()) as out:
            for real, flags, want in ((None, [], 1), (None, ["--allow-unmeasured"], 0), (100.4, [], 0)):
                g["check"] = lambda rows, client, pause: ({row["audio"]: dict(probed, real=real)}, {})
                assert main(["launch", "--out", d] + flags) == want, (real, flags, out.getvalue())
        assert "1 files unmeasured" in out.getvalue(), out.getvalue()
        # the onyx and mainnet sets read their own chain, unless --rpc names one
        seen = []
        g["load_onyx"] = lambda rpc, ns: (seen.append(rpc), ([], []))[1]
        with tempfile.TemporaryDirectory() as d, contextlib.redirect_stdout(io.StringIO()):
            main(["onyx", "mainnet", "--out", d])
            main(["mainnet", "--rpc", "http://127.0.0.1:46657", "--out", d])
        assert seen == [RPC["onyx"], "https://rpc.gno.land:443", "http://127.0.0.1:46657"], seen
    finally:
        g["load_launch"], g["check"], g["load_onyx"] = saved
    print("selftest ok")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("sets", nargs="*", choices=["launch", "onyx", "mainnet"])
    ap.add_argument("--curate", default=os.path.dirname(os.path.abspath(__file__)))
    ap.add_argument("--rpc", help="the chain the onyx or mainnet set reads (default: its public RPC)")
    ap.add_argument("--ns", default="nym-alexiscolin000/gnoradio")
    ap.add_argument("--out", default=tempfile.gettempdir(), help="where the CSV reports go (default: the temp folder, never the repo)")
    ap.add_argument("--sample", type=int, default=0, help="files per source whose real duration is measured (0: all)")
    ap.add_argument("--fix", action="store_true", help="launch: write the measured durations into the batches")
    ap.add_argument("--allow-unmeasured", action="store_true", help="exit 0 though some files' durations could not be read")
    ap.add_argument("--pause", type=int, default=60, help="seconds before failures are tried again")
    ap.add_argument("--selftest", action="store_true")
    a = ap.parse_args(argv)
    if a.selftest or not a.sets:
        return selftest()
    loaded = {s: load_launch(a.curate) if s == "launch" else load_onyx(a.rpc or RPC[s], a.ns) for s in a.sets}
    res, meta = check([r for rows, _ in loaded.values() for r in rows], os.environ.get("JAMENDO_CLIENT_ID", ""), a.pause)
    bad = 0
    for s, (rows, albums) in loaded.items():
        dead, off, unmeasured, real = report(s, rows, albums, res, meta, a.out, a.sample)
        if a.fix and s == "launch" and off:
            changed = fix(a.curate, real)
            print("  fixed %d durations (%d s in all): run again to check" % (len(changed), sum(o - n for o, n in changed.values())))
        bad += dead + off
        if unmeasured and not a.allow_unmeasured:
            print("  %d files unmeasured: a listed duration longer than its file is dead air. Check them by hand"
                  " (durations_%s.csv, empty file_s), then rerun with --allow-unmeasured" % (unmeasured, s))
            bad += unmeasured
    print("\nretries on 429/5xx/network: %s" % (dict(retried) or "none"))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
