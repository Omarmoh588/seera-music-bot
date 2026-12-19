"""Configuration from environment. No secrets in code."""
import os


def env(name: str, default: str = "") -> str:
    return (os.getenv(name) or default).strip()


BOT_TOKEN = env("BOT_TOKEN")
# Render sets RENDER_EXTERNAL_URL automatically for web services.
WEBHOOK_BASE = env("WEBHOOK_BASE", env("RENDER_EXTERNAL_URL")).rstrip("/")
WEBHOOK_SECRET = env("WEBHOOK_SECRET")
PORT = int(env("PORT", "8080") or 8080)

# Limits
MAX_DURATION = int(env("MAX_DURATION", "720"))      # seconds (12 min)
MAX_FILE_MB = int(env("MAX_FILE_MB", "50"))         # Telegram Bot API upload cap
MAX_QUERY_LEN = 200
WORKERS = int(env("WORKERS", "2"))                  # download queue workers
USER_QUEUE_LIMIT = int(env("USER_QUEUE_LIMIT", "2"))  # pending jobs per user

# Optional overrides
YTDLP_BIN = env("YTDLP_BIN", "yt-dlp")
JIOSAAVN_API = env("JIOSAAVN_API", "https://jiosaavn-api-privatecvc2.vercel.app")
SOURCES = [s.strip() for s in env("SOURCES", "soundcloud,jiosaavn,youtube").split(",") if s.strip()]
