"""ffmpeg / ffprobe helpers and mp3 tagging."""
from __future__ import annotations

import asyncio
import os

from mutagen.id3 import ID3, APIC, TALB, TIT2, TPE1, TCON, ID3NoHeaderError
from mutagen.mp3 import MP3


async def _ff(args: list[str], timeout: float = 180) -> tuple[int, str]:
    proc = await asyncio.create_subprocess_exec(
        *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
    )
    try:
        _out, err = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        try:
            proc.kill()
        except ProcessLookupError:
            pass
        return 1, "timeout"
    return proc.returncode, err.decode("utf-8", "ignore")


async def probe_duration(path: str) -> float:
    proc = await asyncio.create_subprocess_exec(
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "csv=p=0", path,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    out, _err = await proc.communicate()
    try:
        return float(out.decode().strip() or 0)
    except ValueError:
        return 0.0


async def to_mp3(src: str, dst: str, bitrate: str = "192k") -> str:
    rc, err = await _ff([
        "ffmpeg", "-v", "error", "-y", "-i", src,
        "-vn", "-c:a", "libmp3lame", "-b:a", bitrate, dst,
    ])
    if rc != 0 or not os.path.exists(dst):
        raise RuntimeError(f"ffmpeg failed: {err[-300:]}")
    return dst


async def make_thumbnail(src: str, dst: str, size: int = 320) -> str | None:
    """Square JPEG under 200 KB, the shape Telegram wants for audio covers."""
    rc, _err = await _ff([
        "ffmpeg", "-v", "error", "-y", "-i", src,
        "-vf", f"scale={size}:{size}:force_original_aspect_ratio=increase,crop={size}:{size}",
        "-q:v", "4", "-frames:v", "1", dst,
    ])
    if rc != 0 or not os.path.exists(dst) or os.path.getsize(dst) > 200_000:
        return None
    return dst


def tag_mp3(path: str, title: str, artist: str, album: str = "", cover_path: str | None = None) -> None:
    """Write ID3 tags so the file keeps its title/artist/cover when downloaded."""
    try:
        tags = ID3(path)
    except ID3NoHeaderError:
        tags = ID3()
    tags.delall("TIT2")
    tags.delall("TPE1")
    tags.delall("TALB")
    tags.delall("APIC")
    tags.add(TIT2(encoding=3, text=title or "Unknown"))
    tags.add(TPE1(encoding=3, text=artist or "Unknown"))
    if album:
        tags.add(TALB(encoding=3, text=album))
    if cover_path and os.path.exists(cover_path):
        with open(cover_path, "rb") as f:
            tags.add(APIC(encoding=3, mime="image/jpeg", type=3, desc="Cover", data=f.read()))
    tags.save(path, v2_version=3)


def audio_duration_sync(path: str) -> int:
    try:
        return int(MP3(path).info.length)
    except Exception:
        return 0
