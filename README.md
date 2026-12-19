# بوت تليجرام للأغاني — Music Bot

تبعتله اسم أغنية، يبعتهالك ملف صوتي (`audio`) جوه تليجرام: تسمعها وتحمّلها من هناك،
باسم الأغنية والمطرب والغلاف.

## إيه اللي بيشتغل فعليًا (اتجرب من سيرفر datacenter)

| المسار | النتيجة | الدليل |
|---|---|---|
| SoundCloud عبر yt-dlp | ✅ شغال — أغاني كاملة | ملف mp3 حقيقي، ffprobe: 234s / 4.6MB، أغاني عربية وإنجليزي |
| JioSaavn API عام | ✅ شغال — 320kbps AAC + غلاف 500×500 | ffprobe: 204s / 7.9MB؛ الكتالوج العربي ضعيف |
| YouTube عبر yt-dlp | ❌ محجوب | «Sign in to confirm you're not a bot» على 7 من 8 فيديوهات |
| yt-dlp بعملاء مختلفين (tv/android/ios/web_safari/mweb…) | ❌ نفس الحجب | كل العملاء رجعوا نفس الخطأ |
| Invidious / Piped | ❌ البحث شغال والملفات لأ | `/api/v1/videos` رجع 403/000 |
| iTunes / Deezer | ⚠️ بحث + بريفيو 30 ثانية بس | مفيش صوت كامل |

عشان كده الترتيب الافتراضي: **SoundCloud → JioSaavn → YouTube** (يتغير من `SOURCES`).

## الملفات

```
bot.py            بوت aiogram 3: /start، بحث، أزرار أحسن ٣، طابور تحميل، webhook/polling
music.py          محرك المصادر: بحث + ترتيب + تحميل
media.py          ffmpeg/ffprobe + كتابة tags وغطاء بـ mutagen
config.py         كل الإعدادات من env — مفيش أي مفتاح في الكود
tests/            اختبارات سريعة + اختبار تنزيل حقيقي
Dockerfile        Python 3.12 + ffmpeg + أحدث yt-dlp
render.yaml       Blueprint للنشر على Render (خطة Free)
```

## التشغيل محليًا

```bash
pip install -r requirements.txt
export BOT_TOKEN=123:ABC          # من BotFather
python3 bot.py                    # polling
```

اختبار المصدر والتحميل بدون تليجرام:

```bash
python3 tests/test_pipeline.py "Amr Diab Tamally Maak"
python3 tests/test_handlers_mock.py "Adele Hello"   # bot كامل ضد Bot وهمي
python3 -m pytest tests/test_logic.py -q
```

## النشر على Render (Free، من غير كارت)

1. ارفع المجلد على GitHub.
2. Render → **New → Blueprint** → اختار الريبو (هيقرأ `render.yaml`).
3. حط `BOT_TOKEN` في Environment (متسيبهوش في الملفات).
4. Deploy. Render بيدّيك رابط زي `https://music-bot-xxxx.onrender.com`
   وبيحقن `RENDER_EXTERNAL_URL` تلقائيًا، والبوت بيسجّل الـ webhook لوحده على
   `…/webhook` بـ `WEBHOOK_SECRET`.
5. جرّب `/start` في تليجرام.

يدوي (لو مش عايز Blueprint): New → Web Service → Runtime: **Docker** → نفس متغيرات البيئة.

## ملاحظات مهمة

- **خطة Free بتنام** بعد ١٥ دقيقة بدون زيارات، وأول رسالة بعد النوم بتاخد ~٥٠ ثانية
  (تليجرام بيعيد المحاولة لوحده). لو عايزه صاحي على طول: بينج كل ١٠ دقايق من
  cron-job.org أو UptimeRobot على `/healthz`.
- **حد تليجرام للبوتات ٥٠ ميجا** للملف، والحد الأقصى للمدة ١٢ دقيقة (`MAX_DURATION`).
  أي ملف أكبر بيتبعت لينك بدل الملف.
- **yt-dlp لازم يتحدث** كل فترة (SoundCloud وYouTube بيغيّروا). الـ Dockerfile بيعمل
  `pip install -U yt-dlp` وقت البناء، فإعادة النشر بتجيب أحدث نسخة.
- **مفيش تسجيل لاستعلامات المستخدمين**: اللوجز بتسجل نوع الخطأ بس، مش نص الرسالة.
- المفاتيح كلها من env، ومفيش أي توكن في الكود.

## الأوامر

- `/start` رسالة ترحيب عربية.
- `/help` طريقة الاستخدام.
- أي نص = اسم أغنية.
- لينك SoundCloud/YouTube = تحميل مباشر.
