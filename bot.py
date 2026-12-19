"""Telegram music bot: send a song name, get an audio file back.

Run modes:
  * Webhook (default on Render): set BOT_TOKEN and let RENDER_EXTERNAL_URL or
    WEBHOOK_BASE point at the public URL. The service binds $PORT.
  * Polling (local dev): set BOT_TOKEN and leave WEBHOOK_BASE empty.
"""
from __future__ import annotations

import asyncio
import html
import logging
import os
import re
import secrets
import shutil
import tempfile
import time
from dataclasses import dataclass, field

import aiohttp
from aiogram import Bot, Dispatcher, F, Router
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ChatAction, ParseMode
from aiogram.filters import Command, CommandStart
from aiogram.types import (
    CallbackQuery,
    FSInputFile,
    InlineKeyboardButton,
    InlineKeyboardMarkup,
    Message,
)

import config
from media import make_thumbnail, probe_duration, tag_mp3
from music import (
    MIN_DURATION,
    DownloadError,
    Track,
    candidates,
    download,
    mmss,
    search,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("musicbot")
# Never log message text: user queries stay out of the logs.
logging.getLogger("aiogram").setLevel(logging.WARNING)
logging.getLogger("aiohttp").setLevel(logging.WARNING)

router = Router()

WELCOME = (
    "أهلاً {name} 👋\n\n"
    "ابعتلي اسم أي أغنية وأنا هبعتهالك ملف صوتي جوه تليجرام — تسمعها وتحمّلها من هنا على طول.\n\n"
    "مثال: <i>تملي معاك عمرو دياب</i>\n"
    "ولو عايز مطرب بس، اكتب اسمه وأنا هجيب أشهر أغانيه."
)

HELP = (
    "الطريقة بسيطة:\n"
    "• اكتب اسم الأغنية (وممكن اسم المطرب معاها).\n"
    "• لو لقيت أكتر من نسخة، هبعتلك أحسن ٣ تختار منهم.\n"
    "• الحد الأقصى للمدة {dur} دقيقة والحجم {size} ميجا، ولو الملف أكبر هبعتلك اللينك."
)

NOT_FOUND = "معلش، ملقيتش حاجة بالاسم ده. جرّب اسم المطرب أو اكتب الاسم بالإنجليزي."


@dataclass
class Job:
    user_id: int
    chat_id: int
    status_id: int
    tracks: list[Track] = field(default_factory=list)
    query: str = ""

    @property
    def track(self) -> Track:
        return self.tracks[0]


queue: asyncio.Queue[Job] = asyncio.Queue()
pending: dict[str, tuple[list[Track], float]] = {}   # token -> (tracks, created_at)
user_jobs: dict[int, int] = {}
PENDING_TTL = 30 * 60
PENDING_MAX = 500


# --------------------------------------------------------------------------- #
# helpers
# --------------------------------------------------------------------------- #

def remember(tracks: list[Track]) -> str:
    now = time.time()
    if len(pending) > PENDING_MAX:
        for k in [k for k, (_, ts) in pending.items() if now - ts > PENDING_TTL]:
            pending.pop(k, None)
        while len(pending) > PENDING_MAX:
            pending.pop(next(iter(pending)))
    token = secrets.token_hex(4)
    pending[token] = (tracks, now)
    return token


def results_keyboard(token: str, tracks: list[Track]) -> InlineKeyboardMarkup:
    rows = []
    for i, t in enumerate(tracks):
        label = f"{i + 1}. {t.title} — {t.artist} ({mmss(t.duration)})"
        if len(label) > 62:
            label = label[:59] + "…"
        rows.append([InlineKeyboardButton(text=label, callback_data=f"pick:{token}:{i}")])
    return InlineKeyboardMarkup(inline_keyboard=rows)


def safe_name(text: str, fallback: str = "audio") -> str:
    text = re.sub(r'[\\/:*?"<>|\n\r\t]+', " ", text or "").strip()
    text = re.sub(r"\s+", " ", text)
    return text[:80] or fallback


async def set_status(bot: Bot, job: Job, text: str) -> None:
    try:
        await bot.edit_message_text(text, chat_id=job.chat_id, message_id=job.status_id)
    except Exception:
        pass


async def fetch_bytes(url: str, dst: str, timeout: int = 40) -> bool:
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=timeout)) as s:
            async with s.get(url, headers={"User-Agent": "Mozilla/5.0"}) as r:
                if r.status != 200:
                    return False
                with open(dst, "wb") as f:
                    async for chunk in r.content.iter_chunked(1 << 16):
                        f.write(chunk)
        return os.path.getsize(dst) > 1000
    except Exception:
        return False


# --------------------------------------------------------------------------- #
# handlers
# --------------------------------------------------------------------------- #

@router.message(CommandStart())
async def on_start(message: Message) -> None:
    name = html.escape(message.from_user.first_name or "")
    await message.answer(WELCOME.format(name=name))


@router.message(Command("help"))
async def on_help(message: Message) -> None:
    await message.answer(HELP.format(dur=config.MAX_DURATION // 60, size=config.MAX_FILE_MB))


@router.message(F.text.regexp(r"^https?://"))
async def on_link(message: Message) -> None:
    url = (message.text or "").strip()
    if not any(h in url for h in ("soundcloud.com", "youtube.com", "youtu.be")):
        await message.answer("اللينكات المدعومة: SoundCloud أو YouTube.")
        return
    source = "soundcloud" if "soundcloud.com" in url else "youtube"
    track = Track(source=source, track_id=url, title="", artist="", duration=0, page_url=url)
    status = await message.answer("🔗 بحمّل من اللينك…")
    await enqueue(message.bot, Job(message.from_user.id, message.chat.id, status.message_id, [track], url))


@router.message(F.text & ~F.text.startswith("/"))
async def on_text(message: Message) -> None:
    query = (message.text or "").strip()
    if not query:
        return
    if len(query) > config.MAX_QUERY_LEN:
        await message.answer("الاسم طويل شوية 🙂 اختصره.")
        return

    status = await message.answer(f"🔎 بدور على «{html.escape(query)}»…")
    try:
        found = await search(query)
    except Exception as e:  # noqa: BLE001
        log.warning("search failed: %s", type(e).__name__)
        found = []

    top = candidates(found, query, k=3) if found else []
    if not top:
        await status.edit_text(NOT_FOUND)
        return

    job = Job(message.from_user.id, message.chat.id, status.message_id, top, query)
    if len(top) == 1:
        await enqueue(message.bot, job)
        return

    token = remember(top)
    await status.edit_text(
        "لقيت أكتر من نسخة، اختار اللي تحبه:",
        reply_markup=results_keyboard(token, top),
    )


@router.callback_query(F.data.startswith("pick:"))
async def on_pick(cb: CallbackQuery) -> None:
    try:
        _, token, idx = (cb.data or "").split(":", 2)
    except ValueError:
        await cb.answer()
        return
    entry = pending.get(token)
    if not entry:
        await cb.answer("الاختيار ده انتهى، ابعت الاسم تاني.", show_alert=True)
        return
    tracks, _ts = entry
    try:
        picked = tracks[int(idx)]
    except (IndexError, ValueError):
        await cb.answer("حصلت مشكلة في الاختيار.", show_alert=True)
        return
    await cb.answer("جاري التحميل…")
    msg = cb.message
    rest = [t for t in tracks if t is not picked]
    try:
        await msg.edit_text(f"⬇️ بحمّل «{html.escape(picked.pretty)}»…")
    except Exception:
        pass
    await enqueue(cb.bot, Job(cb.from_user.id, msg.chat.id, msg.message_id, [picked, *rest], ""))


@router.message()
async def on_other(message: Message) -> None:
    await message.answer("ابعتلي اسم الأغنية مكتوب وأنا هجيبهالك 🎵")


async def enqueue(bot: Bot, job: Job) -> None:
    active = user_jobs.get(job.user_id, 0)
    if active >= config.USER_QUEUE_LIMIT:
        await set_status(bot, job, "عندك طلبات في الطابور، استنى لما تخلص الأول 🙏")
        return
    user_jobs[job.user_id] = active + 1
    await queue.put(job)


# --------------------------------------------------------------------------- #
# worker
# --------------------------------------------------------------------------- #

async def deliver(bot: Bot, job: Job, track: Track) -> bool:
    """Try one candidate. Returns True when the audio was sent."""
    workdir = tempfile.mkdtemp(prefix="song-")
    try:
        await set_status(bot, job, f"⬇️ بحمّل «{html.escape(track.pretty or track.page_url)}»…")
        try:
            path = await download(track, workdir)
        except DownloadError:
            return False

        dur = int(await probe_duration(path))
        if dur and dur < MIN_DURATION:
            return False                      # a clip/preview, try the next one
        if dur and dur > config.MAX_DURATION:
            link = track.page_url or track.stream_url
            await set_status(bot, job, f"⏱ المدة {mmss(dur)} أكبر من الحد ({config.MAX_DURATION // 60} دقيقة).\nاللينك: {link}")
            return True
        size_mb = os.path.getsize(path) / (1024 * 1024)
        if size_mb > config.MAX_FILE_MB:
            link = track.page_url or track.stream_url
            await set_status(bot, job, f"📦 الملف {size_mb:.1f} ميجا أكبر من حد تليجرام ({config.MAX_FILE_MB} ميجا).\nاللينك: {link}")
            return True

        cover_path = None
        thumb_path = None
        if track.cover_url:
            raw_cover = os.path.join(workdir, "cover.jpg")
            if await fetch_bytes(track.cover_url, raw_cover):
                thumb_path = await make_thumbnail(raw_cover, os.path.join(workdir, "thumb.jpg"))
                cover_path = raw_cover if thumb_path else None

        title = track.title or "audio"
        artist = track.artist or "Unknown"
        tag_mp3(path, title, artist, cover_path=cover_path)

        filename = safe_name(f"{track.artist} - {track.title}" if track.artist else track.title) + ".mp3"
        caption = f"🎵 <b>{html.escape(title)}</b>"
        if track.artist:
            caption += f"\n👤 {html.escape(track.artist)}"
        if dur:
            caption += f"\n⏱ {mmss(dur)}"
        caption += f"\n📥 {track.source}"

        await bot.send_chat_action(job.chat_id, ChatAction.UPLOAD_VOICE)
        await bot.send_audio(
            chat_id=job.chat_id,
            audio=FSInputFile(path, filename=filename),
            title=title,
            performer=artist,
            duration=dur or None,
            thumbnail=FSInputFile(thumb_path) if thumb_path else None,
            caption=caption,
        )
        try:
            await bot.delete_message(job.chat_id, job.status_id)
        except Exception:
            pass
        return True
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


async def process(bot: Bot, job: Job) -> None:
    try:
        for track in job.tracks[:3]:
            try:
                if await deliver(bot, job, track):
                    return
            except Exception as e:  # noqa: BLE001
                log.warning("deliver failed: %s", type(e).__name__)
        await set_status(bot, job, "مقدرتش أحمّل النسخة دي 🙏 جرّب اسم تاني أو اختار نسخة مختلفة.")
    finally:
        user_jobs[job.user_id] = max(0, user_jobs.get(job.user_id, 1) - 1)


async def worker(bot: Bot, n: int) -> None:
    while True:
        job = await queue.get()
        try:
            await process(bot, job)
        except Exception as e:  # noqa: BLE001
            log.warning("worker %s error: %s", n, type(e).__name__)
        finally:
            queue.task_done()


# --------------------------------------------------------------------------- #
# bootstrap
# --------------------------------------------------------------------------- #

async def main() -> None:
    if not config.BOT_TOKEN:
        raise SystemExit("BOT_TOKEN is not set")

    bot = Bot(config.BOT_TOKEN, default=DefaultBotProperties(parse_mode=ParseMode.HTML))
    dp = Dispatcher()
    dp.include_router(router)

    async def on_startup() -> None:
        for i in range(config.WORKERS):
            asyncio.create_task(worker(bot, i))
        if config.WEBHOOK_BASE:
            url = f"{config.WEBHOOK_BASE}/webhook"
            kwargs: dict = {"drop_pending_updates": False, "allowed_updates": ["message", "callback_query"]}
            if config.WEBHOOK_SECRET:
                kwargs["secret_token"] = config.WEBHOOK_SECRET
            await bot.set_webhook(url, **kwargs)
            log.info("webhook set: %s", url)
        else:
            await bot.delete_webhook(drop_pending_updates=False)
            log.info("polling mode")

    async def on_shutdown() -> None:
        await bot.session.close()

    dp.startup.register(on_startup)
    dp.shutdown.register(on_shutdown)

    if config.WEBHOOK_BASE:
        from aiohttp import web
        from aiogram.webhook.aiohttp_server import SimpleRequestHandler, setup_application

        app = web.Application()

        async def health(_request):
            return web.json_response({"ok": True})

        app.router.add_get("/", health)
        app.router.add_get("/healthz", health)
        SimpleRequestHandler(
            dispatcher=dp, bot=bot, secret_token=config.WEBHOOK_SECRET or None
        ).register(app, path="/webhook")
        setup_application(app, dp, bot=bot)
        web.run_app(app, host="0.0.0.0", port=config.PORT)
    else:
        await dp.start_polling(bot, allowed_updates=["message", "callback_query"])


if __name__ == "__main__":
    asyncio.run(main())
