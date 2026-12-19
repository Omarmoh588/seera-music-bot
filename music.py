"""Audio source engine.

Order of sources (configurable with SOURCES env):
  soundcloud -> jiosaavn -> youtube

Verified from a datacenter IP on 2026-12-19:
  * SoundCloud via yt-dlp: full tracks download fine (best path).
  * JioSaavn public API: full tracks (320 kbps AAC) + cover art, catalogue is hit and miss.
  * YouTube via yt-dlp: blocked with "Sign in to confirm you're not a bot" for almost every video.
"""
from __future__ import annotations

import asyncio
import html as html_lib
import json
import os
import re
import urllib.parse
from dataclasses import dataclass, field
from typing import Iterable

import aiohttp

from config import JIOSAAVN_API, MAX_DURATION, SOURCES, YTDLP_BIN

UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
)
_DASH = re.compile(r"\s+[-–—]\s+|\s+_\s+")
_WORD = re.compile(r"[^\w\u0600-\u06FF]+", re.UNICODE)


@dataclass
class Track:
    source: str
    track_id: str
    title: str
    artist: str
    duration: int            # seconds
    page_url: str = ""
    stream_url: str = ""     # direct audio url (jiosaavn)
    cover_url: str = ""
    uploader: str = ""
    extra: dict = field(default_factory=dict)

    @property
    def pretty(self) -> str:
        who = f" — {self.artist}" if self.artist else ""
        return f"{self.title}{who}"


def mmss(seconds: int) -> str:
    seconds = max(0, int(seconds or 0))
    return f"{seconds // 60}:{seconds % 60:02d}"


def split_title(title: str, uploader: str) -> tuple[str, str]:
    """'Artist - Song' -> (song, artist); otherwise (title, uploader)."""
    title = (title or "").strip()
    parts = _DASH.split(title, maxsplit=1)
    if len(parts) == 2 and parts[0].strip() and parts[1].strip():
        return parts[1].strip(), parts[0].strip()
    return title, (uploader or "").strip()


async def _run(args: list[str], timeout: float) -> tuple[int, str, str]:
    proc = await asyncio.create_subprocess_exec(
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        try:
            proc.kill()
        except ProcessLookupError:
            pass
        raise
    return proc.returncode, out.decode("utf-8", "ignore"), err.decode("utf-8", "ignore")


# --------------------------------------------------------------------------- #
# Search
# --------------------------------------------------------------------------- #

async def _ytdlp_search(prefix: str, query: str, limit: int, source: str) -> list[Track]:
    cmd = [YTDLP_BIN, "--no-warnings", "--flat-playlist", "-J", f"{prefix}{limit}:{query}"]
    try:
        rc, out, _err = await _run(cmd, timeout=60)
    except asyncio.TimeoutError:
        return []
    if rc != 0 or not out.strip():
        return []
    try:
        data = json.loads(out)
    except json.JSONDecodeError:
        return []
    tracks: list[Track] = []
    for e in data.get("entries") or []:
        if not e:
            continue
        thumbs = e.get("thumbnails") or []
        cover = ""
        for t in thumbs:
            if t.get("width") in (500, 400):
                cover = t.get("url") or cover
        if not cover and thumbs:
            cover = thumbs[-1].get("url") or ""
        title, artist = split_title(e.get("title") or "", e.get("uploader") or "")
        tracks.append(
            Track(
                source=source,
                track_id=str(e.get("id") or ""),
                title=title or (e.get("title") or ""),
                artist=artist,
                duration=int(e.get("duration") or 0),
                page_url=e.get("webpage_url") or "",
                cover_url=cover,
                uploader=e.get("uploader") or "",
            )
        )
    return tracks


async def search_soundcloud(query: str, limit: int = 10) -> list[Track]:
    return await _ytdlp_search("scsearch", query, limit, "soundcloud")


async def search_youtube(query: str, limit: int = 8) -> list[Track]:
    return await _ytdlp_search("ytsearch", query, limit, "youtube")


async def search_jiosaavn(query: str, limit: int = 10) -> list[Track]:
    url = f"{JIOSAAVN_API.rstrip('/')}/search/songs"
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=25)) as s:
            async with s.get(url, params={"query": query, "limit": str(limit)}, headers={"User-Agent": UA}) as r:
                if r.status != 200:
                    return []
                data = await r.json(content_type=None)
    except Exception:
        return []
    results = (((data or {}).get("data") or {}).get("results")) or []
    tracks: list[Track] = []
    for r in results:
        try:
            dur = int(r.get("duration") or 0)
        except (TypeError, ValueError):
            dur = 0
        images = r.get("image") or []
        cover = ""
        if isinstance(images, list) and images:
            cover = images[-1].get("link") or ""
        urls = r.get("downloadUrl") or []
        best = ""
        if isinstance(urls, list) and urls:
            for u in urls:
                if u.get("quality") == "320kbps":
                    best = u.get("link") or ""
            best = best or (urls[-1].get("link") or "")
        artists = ""
        prim = r.get("artists") or {}
        if isinstance(prim, dict):
            names = [a.get("name") for a in (prim.get("primary") or []) if isinstance(a, dict)]
            artists = ", ".join([n for n in names if n])
        if not artists:
            artists = r.get("primaryArtists") or ""
        if isinstance(artists, str) and "<a" in artists:
            artists = re.sub(r"<[^>]+>", "", artists)
        name = html_lib.unescape(re.sub(r"<[^>]+>", "", r.get("name") or ""))
        tracks.append(
            Track(
                source="jiosaavn",
                track_id=str(r.get("id") or ""),
                title=name,
                artist=html_lib.unescape((artists or "").strip()),
                duration=dur,
                page_url=r.get("url") or "",
                stream_url=best,
                cover_url=cover,
            )
        )
    return tracks


async def search(query: str) -> list[Track]:
    """Search every enabled source in order and merge results."""
    found: list[Track] = []
    for src in SOURCES:
        try:
            if src == "soundcloud":
                got = await search_soundcloud(query)
            elif src == "jiosaavn":
                got = await search_jiosaavn(query)
            elif src == "youtube":
                got = await search_youtube(query)
            else:
                got = []
        except Exception:
            got = []
        if got:
            found.extend(got)
        # SoundCloud alone usually has plenty; stop early only if we have enough
        if len(found) >= 6 and src == "soundcloud":
            break
    return found


MIN_DURATION = 45  # anything shorter is a preview clip, not a song


def candidates(tracks: Iterable[Track], query: str, k: int = 3) -> list[Track]:
    """Drop clips and over-long uploads before ranking, with graceful fallbacks."""
    tracks = list(tracks)
    pool = [t for t in tracks if t.duration == 0 or MIN_DURATION <= t.duration <= MAX_DURATION]
    if not pool:
        pool = [t for t in tracks if t.duration == 0 or t.duration <= MAX_DURATION * 2]
    if not pool:
        pool = tracks
    return rank(pool, query, k)


def rank(tracks: Iterable[Track], query: str, k: int = 3) -> list[Track]:
    words = [w for w in _WORD.split(query.lower()) if w]
    ql = query.lower()

    def score(t: Track) -> float:
        hay = f"{t.title} {t.artist} {t.uploader}".lower()
        s = sum(1.0 for w in words if w in hay) / max(1, len(words))
        if t.duration <= 0:
            s -= 0.25
        elif t.duration < MIN_DURATION:
            s -= 0.8
        elif t.duration > MAX_DURATION:
            s -= 0.4
        low = t.title.lower()
        for bad, pen in (("karaoke", 0.5), ("instrumental", 0.35), ("cover", 0.15), ("remix", 0.12), ("slowed", 0.2), ("8d", 0.2)):
            if bad in low and bad not in ql:
                s -= pen
        if t.artist and t.artist.lower() in ql:
            s += 0.15
        return s

    seen: set[str] = set()
    out: list[Track] = []
    for t in sorted(tracks, key=score, reverse=True):
        key = f"{t.title.lower()}|{t.artist.lower()}"
        if key in seen:
            continue
        seen.add(key)
        out.append(t)
        if len(out) >= k:
            break
    return out


# --------------------------------------------------------------------------- #
# Download
# --------------------------------------------------------------------------- #

class DownloadError(Exception):
    pass


async def download(track: Track, workdir: str) -> str:
    """Download the track's audio and return the path of an mp3 file."""
    os.makedirs(workdir, exist_ok=True)
    if track.source == "jiosaavn":
        return await _download_jiosaavn(track, workdir)
    return await _download_ytdlp(track, workdir)


async def _download_ytdlp(track: Track, workdir: str) -> str:
    target = track.page_url or track.track_id
    if not target:
        raise DownloadError("no url")
    outtmpl = os.path.join(workdir, "audio.%(ext)s")
    cmd = [
        YTDLP_BIN, "--no-warnings", "--no-playlist",
        "-f", "bestaudio/best",
        "--extract-audio", "--audio-format", "mp3", "--audio-quality", "4",
        "-o", outtmpl, target,
    ]
    try:
        rc, _out, err = await _run(cmd, timeout=240)
    except asyncio.TimeoutError:
        raise DownloadError("timeout")
    path = os.path.join(workdir, "audio.mp3")
    if rc != 0 or not os.path.exists(path) or os.path.getsize(path) < 20000:
        raise DownloadError((err or "download failed")[-300:])
    return path


async def _download_jiosaavn(track: Track, workdir: str) -> str:
    if not track.stream_url:
        raise DownloadError("no stream url")
    raw = os.path.join(workdir, "source.m4a")
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=180)) as s:
            async with s.get(track.stream_url, headers={"User-Agent": UA}) as r:
                if r.status != 200:
                    raise DownloadError(f"http {r.status}")
                with open(raw, "wb") as f:
                    async for chunk in r.content.iter_chunked(1 << 16):
                        f.write(chunk)
    except aiohttp.ClientError as e:
        raise DownloadError(str(e))
    if not os.path.exists(raw) or os.path.getsize(raw) < 20000:
        raise DownloadError("empty file")
    from media import to_mp3
    mp3 = os.path.join(workdir, "audio.mp3")
    await to_mp3(raw, mp3)
    return mp3
