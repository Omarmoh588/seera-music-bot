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

function titleMatchRatio(results, query) {
  const qTokens = norm(query).split(" ").filter(Boolean);
  let best = 0;
  for (const s of results) {
    const title = norm(s.name);
    const hit = qTokens.filter(function (t) { return title.indexOf(t) >= 0; }).length / Math.max(1, qTokens.length);
    if (hit > best) best = hit;
  }
  return best;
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


let SC_CID = "";  // set from env.SC_CLIENT_ID at request time

async function scSearch(q) {
  const url = "https://api-v2.soundcloud.com/search/tracks?q=" + encodeURIComponent(q) + "&client_id=" + SC_CID + "&limit=8";
  const r = await fetch(url);
  if (!r.ok) return [];
  const d = await r.json();
  return d.collection || [];
}

function scRank(items, qTokens, qNorm) {
  const bad = ["cover", "karaoke", "instrumental", "remix", "rmx", "slowed", "reverb", "nightcore",
    "mashup", "edit", "dj", "tribute", "lofi", "8d",
    "\u062a\u0648\u0632\u064a\u0639", "\u0631\u064a\u0645\u0643\u0633", "\u0643\u0648\u0641\u0631"];
  const minRatio = qTokens.length <= 1 ? 0.99 : 0.4;
  const cands = [];
  for (const t of items) {
    const dur = Math.round((t.duration || 0) / 1000);
    if (dur < 60 || dur > 900) continue;
    if (t.streamable === false) continue;
    const pol = String(t.policy || "ALLOW").toUpperCase();
    if (pol !== "ALLOW" && pol !== "MONETIZE") continue;
    const title = norm(t.title);
    const user = norm((t.user || {}).username);
    let skip = false;
    for (const b of bad) {
      if ((title.indexOf(b) >= 0 || user.indexOf(b) >= 0) && qNorm.indexOf(b) < 0) skip = true;
    }
    if (skip) continue;
    let hit = 0;
    for (const w of qTokens) { if (title.indexOf(w) >= 0 || user.indexOf(w) >= 0) hit++; }
    const ratio = hit / Math.max(1, qTokens.length);
    if (ratio < minRatio) continue;
    let allInTitle = true;
    for (const w of qTokens) { if (title.indexOf(w) < 0) allInTitle = false; }
    let um = 0;
    for (const w of qTokens) { if (w.length > 2 && user.indexOf(w) >= 0) um++; }
    cands.push({
      t: t,
      verified: (t.user && t.user.verified) ? 1 : 0,
      um: um / Math.max(1, qTokens.length),
      plays: t.playback_count || 0,
      all: allInTitle ? 1 : 0,
      ratio: ratio,
    });
  }
  cands.sort(function (a, b) {
    if (b.verified !== a.verified) return b.verified - a.verified;
    if (b.um !== a.um) return b.um - a.um;
    if (b.plays !== a.plays) return b.plays - a.plays;
    if (b.all !== a.all) return b.all - a.all;
    return b.ratio - a.ratio;
  });
  const seen = {};
  const out = [];
  for (const c of cands) {
    const key = String(c.t.title || "").toLowerCase().slice(0, 40);
    if (seen[key]) continue;
    seen[key] = 1;
    out.push(c.t);
    if (out.length >= 5) break;
  }
  return out;
}

function scTrackById(id) {
  return fetch("https://api-v2.soundcloud.com/tracks/" + id + "?client_id=" + SC_CID)
    .then(function (r) { return r.json(); })
    .catch(function () { return null; });
}

function scButtons(tracks) {
  const rows = [];
  for (let i = 0; i < Math.min(3, tracks.length); i++) {
    const t = tracks[i];
    const dur = Math.round((t.duration || 0) / 1000);
    const label = (i + 1) + ". " + String(t.title || "").slice(0, 34) + " — " +
      String((t.user || {}).username || "").slice(0, 20) + " (" + Math.floor(dur / 60) + ":" + String(dur % 60).padStart(2, "0") + ")";
    rows.push([{ text: label, callback_data: "sc:" + t.id }]);
  }
  return { inline_keyboard: rows };
}

async function scAudioBytes(trackId) {
  const meta = await (await fetch("https://api-v2.soundcloud.com/tracks/" + trackId + "?client_id=" + SC_CID)).json();
  const trs = (meta.media || {}).transcodings || [];
  const tr = trs.find(function (x) { return x.preset === "aac_160k"; }) || trs[0];
  if (!tr) return null;
  const res = await (await fetch(tr.url + "?client_id=" + SC_CID)).json();
  if (!res || !res.url) return null;
  const pl = await (await fetch(res.url)).text();
  const base = res.url.split("?")[0];
  let initUrl = "";
  const m = pl.match(/#EXT-X-MAP:URI="([^"]+)"/);
  if (m) initUrl = m[1].startsWith("http") ? m[1] : new URL(m[1], base).href;
  const segs = pl.split("\n").map(function (l) { return l.trim(); })
    .filter(function (l) { return l && l.charAt(0) !== "#"; })
    .map(function (l) { return l.startsWith("http") ? l : new URL(l, base).href; });
  const parts = [];
  if (initUrl) parts.push(new Uint8Array(await (await fetch(initUrl)).arrayBuffer()));
  for (const u of segs) parts.push(new Uint8Array(await (await fetch(u)).arrayBuffer()));
  const total = parts.reduce(function (n, p) { return n + p.length; }, 0);
  if (!total) return null;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

async function sendSoundCloud(env, chatId, track) {
  const bytes = await scAudioBytes(track.id);
  if (!bytes) return false;
  const dur = Math.round((track.duration || 0) / 1000);
  const title = String(track.title || "audio").slice(0, 120);
  const artist = String((track.user || {}).username || "Unknown").slice(0, 120);
  const fd = new FormData();
  fd.append("chat_id", String(chatId));
  fd.append("audio", new Blob([bytes], { type: "audio/mp4" }), "song.m4a");
  fd.append("title", title);
  fd.append("performer", artist);
  if (dur) fd.append("duration", String(dur));
  const art = track.artwork_url || (track.user || {}).avatar_url;
  if (art) fd.append("thumbnail", String(art).replace("-large", "-t500x500"));
  fd.append("caption", "🎵 " + title + "\n👤 " + artist);
  const r = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/sendAudio", { method: "POST", body: fd });
  try { const j = await r.json(); return !!j.ok; } catch (e) { return false; }
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST") return new Response("ok");
    SC_CID = (env && env.SC_CLIENT_ID) || "wWpjnJprPZHR7iMxKjkXiVEcOEGPrC6t";
    let u;
    try { u = await request.json(); } catch (e) { return new Response("ok"); }

    if (u.callback_query) {
      const cq = u.callback_query;
      await tg(env, "answerCallbackQuery", { callback_query_id: cq.id });
      const data = String(cq.data || "");
      if (data.indexOf("sc:") === 0) {
        const tr = await scTrackById(data.slice(3));
        if (tr) await sendSoundCloud(env, cq.message.chat.id, tr);
        return new Response("ok");
      }
      const s = await songById(data.slice(2));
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
    let results = rankSongs(raw, text);

    // artist-name-only queries: JioSaavn returns remixes, so try SoundCloud first
    const qTokCount = norm(text).split(" ").filter(Boolean).length;
    const artistOnly = qTokCount <= 2 || (raw.length > 0 && titleMatchRatio(raw, text) < 0.4);
    if (artistOnly || !results.length) {
      try {
        const qTokens = norm(text).split(" ").filter(Boolean);
        const items = await scSearch(text);
        const ranked = scRank(items, qTokens, norm(text));
        if (ranked.length === 1) {
          const okSc = await sendSoundCloud(env, chatId, ranked[0]);
          if (okSc) return new Response("ok");
        } else if (ranked.length > 1) {
          await tg(env, "sendMessage", {
            chat_id: chatId,
            text: "اختار الأغنية اللي تحبها:",
            reply_markup: scButtons(ranked),
          });
          return new Response("ok");
        }
      } catch (e) {}
    }
    if (!results.length) {
      // fall back to SoundCloud (full tracks, no ffmpeg needed)
      try {
        const qn = norm(text);
        const qTokens = qn.split(" ").filter(Boolean);
        const items = await scSearch(text);
        const pick = scPick(items, qTokens, norm(text));
        if (pick) {
          const okSc = await sendSoundCloud(env, chatId, pick);
          if (okSc) return new Response("ok");
        }
      } catch (e) {}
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
