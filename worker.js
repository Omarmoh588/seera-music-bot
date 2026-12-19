const SAAVN = "https://jiosaavn-api-privatecvc2.vercel.app";

async function tg(env, method, payload) {
  const r = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  try { return await r.json(); } catch (e) { return {}; }
}

function clean(s) {
  return String(s || "").replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&#39;/g, "'").trim();
}

function fmt(sec) {
  sec = parseInt(sec || 0, 10);
  return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
}

function bestUrl(urls) {
  if (!Array.isArray(urls) || !urls.length) return "";
  const hi = urls.find(function (u) { return u.quality === "320kbps"; })
    || urls.find(function (u) { return u.quality === "160kbps"; })
    || urls[urls.length - 1];
  return hi && hi.link ? hi.link : "";
}

function coverUrl(img) {
  if (!Array.isArray(img) || !img.length) return undefined;
  const hi = img[img.length - 1];
  return hi && hi.link ? hi.link : undefined;
}

async function sendSong(env, chatId, s) {
  const audio = bestUrl(s.downloadUrl);
  if (!audio) {
    await tg(env, "sendMessage", { chat_id: chatId, text: "مقدرتش أجيب الملف ده 🙏 جرّب أغنية تانية." });
    return;
  }
  const title = clean(s.name) || "audio";
  const artist = clean(s.primaryArtists) || "Unknown";
  const payload = {
    chat_id: chatId,
    audio: audio,
    title: title,
    performer: artist,
    duration: parseInt(s.duration || 0, 10) || undefined,
    caption: "🎵 " + title + "\n👤 " + artist,
  };
  const art = coverUrl(s.image);
  if (art) payload.thumbnail = art;
  const res = await tg(env, "sendAudio", payload);
  if (!res || res.ok === false) {
    await tg(env, "sendMessage", { chat_id: chatId, text: "الملف كبير على تليجرام أو مش متاح.\nاللينك: " + audio });
  }
}


function norm(s) {
  return String(s || "").toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim();
}

function scoreSong(s, qTokens, qNorm) {
  const title = norm(s.name);
  const artist = norm(s.primaryArtists);
  const titleHit = qTokens.filter(function (t) { return title.indexOf(t) >= 0; }).length;
  const artistHit = qTokens.filter(function (t) { return artist.indexOf(t) >= 0; }).length;
  let sc = 0.65 * (titleHit / qTokens.length) + 0.35 * (artistHit / qTokens.length);
  const aTokens = artist.split(" ").filter(Boolean);
  if (aTokens.length && aTokens.some(function (a) { return a.length > 2 && qNorm.indexOf(a) >= 0; })) sc += 0.25;
  const bad = ["cover", "karaoke", "instrumental", "remix", "tribute", "slowed", "lofi", "\u0645\u064a\u0643\u0633", "\u0645\u064a\u062c\u0627 \u0645\u064a\u0643\u0633"];
  for (const b of bad) { if (title.indexOf(b) >= 0 && qNorm.indexOf(b) < 0) sc -= 0.3; }
  const dur = parseInt(s.duration || 0, 10);
  if (dur && dur < 60) sc -= 0.35;
  return sc;
}

function rankSongs(results, query) {
  const qNorm = norm(query);
  const qTokens = qNorm.split(" ").filter(Boolean);
  if (!qTokens.length) return [];
  const scored = results.map(function (s) { return { s: s, sc: scoreSong(s, qTokens, qNorm) }; });
  scored.sort(function (a, b) { return b.sc - a.sc; });
  return scored.filter(function (x) { return x.sc >= 0.5; }).map(function (x) { return x.s; });
}

async function searchSongs(q) {
  const r = await fetch(SAAVN + "/search/songs?query=" + encodeURIComponent(q) + "&limit=10");
  if (!r.ok) return [];
  const d = await r.json();
  return (d && d.data && d.data.results) || [];
}

async function songById(id) {
  const r = await fetch(SAAVN + "/songs?id=" + encodeURIComponent(id));
  if (!r.ok) return null;
  const d = await r.json();
  const data = d && d.data;
  if (!data) return null;
  return Array.isArray(data) ? data[0] : data;
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST") return new Response("ok");
    let u;
    try { u = await request.json(); } catch (e) { return new Response("ok"); }

    if (u.callback_query) {
      const cq = u.callback_query;
      await tg(env, "answerCallbackQuery", { callback_query_id: cq.id });
      const s = await songById(String(cq.data || "").slice(2));
      if (s) await sendSong(env, cq.message.chat.id, s);
      return new Response("ok");
    }

    const m = u.message;
    if (!m || !m.text) return new Response("ok");
    const chatId = m.chat.id;
    const text = m.text.trim();

    if (text.indexOf("/help") === 0) {
      await tg(env, "sendMessage", {
        chat_id: chatId,
        text: "الطريقة بسيطة:\n• اكتب اسم الأغنية (وممكن اسم المطرب معاها).\n• لو فيه أكتر من نسخة، هبعتلك ٣ تختار منهم.\n• بعد الاختيار الملف الصوتي يوصلك جوه تليجرام تسمعه وتحمّله.",
      });
      return new Response("ok");
    }
    if (text.charAt(0) === "/" && text.indexOf("/start") !== 0) {
      await tg(env, "sendMessage", { chat_id: chatId, text: "ابعتلي اسم الأغنية مكتوب وأنا هجيبهالك 🎵" });
      return new Response("ok");
    }
    if (text.indexOf("/start") === 0) {
      await tg(env, "sendMessage", {
        chat_id: chatId,
        text: "أهلاً 👋\nابعتلي اسم أي أغنية وأنا هبعتهالك ملف صوتي جوه تليجرام — تسمعها وتحمّلها من هنا.\nمثال: تملي معاك عمرو دياب",
      });
      return new Response("ok");
    }

    const raw = await searchSongs(text);
    const results = rankSongs(raw, text);
    if (!results.length) {
      await tg(env, "sendMessage", { chat_id: chatId, text: "معلش، ملقيتش حاجة بالاسم ده 🙏 جرّب اسم تاني." });
      return new Response("ok");
    }
    if (results.length === 1) {
      await sendSong(env, chatId, results[0]);
      return new Response("ok");
    }
    const top = results.slice(0, 3);
    const kb = top.map(function (s, i) {
      return [{ text: (i + 1) + ". " + clean(s.name) + " — " + clean(s.primaryArtists) + " (" + fmt(s.duration) + ")", callback_data: "s:" + s.id }];
    });
    await tg(env, "sendMessage", { chat_id: chatId, text: "اختار الأغنية اللي تحبها:", reply_markup: { inline_keyboard: kb } });
    return new Response("ok");
  },
};
