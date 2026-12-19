const SAAVN = "https://jiosaavn-api-privatecvc2.vercel.app";
let SC_CID = "";
let LAST = null;
let LASTLINK = "";
let LASTERR = "";

async function tg(env, method, payload) {
  const r = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  try {
    const j = await r.json();
    if (j && j.ok === false) {
      LASTERR = String(j.description || "error").slice(0, 160);
      if (payload && payload.business_connection_id && /business/i.test(String(j.description || ""))) {
        const p2 = Object.assign({}, payload);
        delete p2.business_connection_id;
        try {
          const r2 = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method, {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p2),
          });
          const j2 = await r2.json();
          if (j2 && j2.ok) return j2;
        } catch (e2) {}
      }
    }
    return j;
  } catch (e) { return {}; }
}

function clean(s) {
  return String(s || "").replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&#39;/g, "'").trim();
}
function fmt(sec) {
  sec = parseInt(sec || 0, 10);
  return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
}
function norm(s) {
  return String(s || "").toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim();
}
function tokens(s) { return norm(s).split(" ").filter(Boolean); }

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

// ---------------- settings / users (KV) ----------------
const DEFAULT_SETTINGS = { maxDuration: 900, results: 3, sc: true, jio: true, order: "sc" };
async function logErr(env, tag, e) {
  try {
    if (!env.STATS) return;
    const k = "log:" + Date.now() + ":" + Math.random().toString(36).slice(2, 6);
    await env.STATS.put(k, JSON.stringify({
      tag: String(tag || "").slice(0, 120),
      msg: String((e && e.message) || e || "").slice(0, 300),
      stack: String((e && e.stack) || "").slice(0, 600),
      ts: Date.now(),
    }), { expirationTtl: 86400 });
  } catch (x) {}
}

async function getSettings(env) {
  try {
    if (!env.STATS) return Object.assign({}, DEFAULT_SETTINGS);
    const raw = await env.STATS.get("settings");
    return raw ? Object.assign({}, DEFAULT_SETTINGS, JSON.parse(raw)) : Object.assign({}, DEFAULT_SETTINGS);
  } catch (e) { return Object.assign({}, DEFAULT_SETTINGS); }
}
async function putSettings(env, st) {
  try { if (env.STATS) await env.STATS.put("settings", JSON.stringify(st)); } catch (e) {}
}
async function trackUser(env, from) {
  try {
    if (!env.STATS || !from || !from.id) return;
    const raw = await env.STATS.get("users");
    const users = raw ? JSON.parse(raw) : [];
    const i = users.findIndex(function (x) { return x.id === from.id; });
    const rec = { id: from.id, name: (from.first_name || "") + (from.username ? " @" + from.username : ""), ts: Date.now() };
    if (i >= 0) users[i] = rec; else users.push(rec);
    await env.STATS.put("users", JSON.stringify(users.slice(-500)));
  } catch (e) {}
}
async function getUsers(env) {
  try { const raw = env.STATS ? await env.STATS.get("users") : null; return raw ? JSON.parse(raw) : []; } catch (e) { return []; }
}
async function getBans(env) {
  try { const raw = env.STATS ? await env.STATS.get("bans") : null; return raw ? JSON.parse(raw) : []; } catch (e) { return []; }
}
async function putBans(env, bans) {
  try { if (env.STATS) await env.STATS.put("bans", JSON.stringify(bans)); } catch (e) {}
}

// ---------------- stats (KV) ----------------
async function bumpStats(env, entry) {
  try {
    if (!env.STATS) return;
    const raw = await env.STATS.get("stats");
    const st = raw ? JSON.parse(raw) : { count: 0, last: [] };
    st.count = (st.count || 0) + 1;
    st.last = [entry].concat(st.last || []).slice(0, 5);
    await env.STATS.put("stats", JSON.stringify(st));
  } catch (e) {}
}
async function readStats(env) {
  try {
    if (!env.STATS) return { count: 0, last: [] };
    const raw = await env.STATS.get("stats");
    return raw ? JSON.parse(raw) : { count: 0, last: [] };
  } catch (e) { return { count: 0, last: [] }; }
}

// ---------------- JioSaavn ----------------
async function searchSongs(q, limit) {
  const r = await fetch(SAAVN + "/search/songs?query=" + encodeURIComponent(q) + "&limit=" + (limit || 10));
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
async function sendSong(env, chatId, s, extra) {
  const stC = await getSettings(env);
  const audio = bestUrl(s.downloadUrl);
  if (!audio) return false;
  const title = clean(s.name) || "audio";
  const artist = clean(s.primaryArtists) || "Unknown";
  const dur = parseInt(s.duration || 0, 10) || 0;
  const cap = stC.caption ? stC.caption : ("\u{1F3B5} " + title + "\n\u{1F464} " + artist);
  const art = coverUrl(s.image);
  const base = { chat_id: chatId, audio: audio, title: title, performer: artist, caption: cap };
  if (dur) base.duration = dur;
  const res = await tg(env, "sendAudio", base);
  if (res && res.ok) {
    const isAudio = !!(res.result && res.result.audio);
    if (isAudio) {
      LAST = { src: "jio", song: s };
      await bumpStats(env, { t: title, a: artist, src: "jiosaavn" });
      return true;
    }
    try { await tg(env, "deleteMessage", { chat_id: chatId, message_id: res.result.message_id }); } catch (e) {}
  }
  let bytes = null;
  try {
    const r = await fetch(audio);
    if (r.ok) bytes = await r.arrayBuffer();
  } catch (e) {}
  if (!bytes || bytes.byteLength < 10000) return false;
  if (bytes.byteLength > 45 * 1024 * 1024) {
    await tg(env, "sendMessage", Object.assign({ chat_id: chatId, text: "الأغنية أكبر من حد تليجرام (50MB) — ده اللينك:\n" + audio }, extra || {}));
    return true;
  }
  const fname = (artist + " - " + title).replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 90) + ".m4a";
  const fd = new FormData();
  fd.append("chat_id", String(chatId));
  fd.append("audio", new Blob([bytes], { type: "audio/mp4" }), fname);
  fd.append("title", title);
  fd.append("performer", artist);
  if (dur) fd.append("duration", String(dur));
  if (art) {
    try {
      const ar = await fetch(art);
      if (ar.ok) {
        const buf = await ar.arrayBuffer();
        if (buf.byteLength > 1000 && buf.byteLength < 300000) fd.append("thumbnail", new Blob([buf], { type: "image/jpeg" }), "cover.jpg");
      }
    } catch (e) {}
  }
  fd.append("caption", cap);
  if (extra) {
    if (extra.business_connection_id) fd.append("business_connection_id", extra.business_connection_id);
    if (extra.reply_parameters) fd.append("reply_parameters", JSON.stringify(extra.reply_parameters));
  }
  const r2 = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/sendAudio", { method: "POST", body: fd });
  let ok = false;
  try { ok = !!(await r2.json()).ok; } catch (e) { ok = false; }
  if (ok) { LAST = { src: "jio", song: s }; await bumpStats(env, { t: title, a: artist, src: "jiosaavn" }); }
  return ok;
}

function scoreSong(s, qTokens, qNorm) {
  const title = norm(s.name);
  const artist = norm(s.primaryArtists);
  const titleHit = qTokens.filter(function (t) { return title.indexOf(t) >= 0; }).length;
  const artistHit = qTokens.filter(function (t) { return artist.indexOf(t) >= 0; }).length;
  let sc = 0.65 * (titleHit / qTokens.length) + 0.35 * (artistHit / qTokens.length);
  const aTokens = artist.split(" ").filter(Boolean);
  if (aTokens.length && aTokens.some(function (a) { return a.length > 2 && qNorm.indexOf(a) >= 0; })) sc += 0.25;
  const bad = ["cover", "karaoke", "instrumental", "remix", "tribute", "slowed", "lofi"];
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
  return scored.filter(function (x) { return x.sc >= 0.45; }).map(function (x) { return x.s; });
}
function jioStrict(results, title, artist) {
  const at = norm(artist).split(" ").filter(function (w) { return w.length > 2; });
  const tt = norm(title).split(" ").filter(Boolean);
  let best = null, bestScore = -1;
  for (const s of results) {
    const sa = norm(s.primaryArtists);
    let aHit = 0;
    for (const w of at) { if (sa.indexOf(w) >= 0) aHit++; }
    if (at.length && aHit === 0) continue;
    const st = norm(s.name);
    let tHit = 0;
    for (const w of tt) { if (st.indexOf(w) >= 0) tHit++; }
    const score = (aHit / Math.max(1, at.length)) + (tHit / Math.max(1, tt.length));
    if (score > bestScore) { bestScore = score; best = s; }
  }
  return bestScore >= 1.0 ? best : null;
}
function jioButtons(results) {
  const rows = [];
  for (let i = 0; i < Math.min(3, results.length); i++) {
    const s = results[i];
    rows.push([{
      text: (i + 1) + ". " + clean(s.name).slice(0, 34) + " — " + clean(s.primaryArtists).slice(0, 20) + " (" + fmt(s.duration) + ")",
      callback_data: "s:" + s.id,
    }]);
  }
  return { inline_keyboard: rows };
}

// ---------------- iTunes ----------------
async function deezerJson(url) {
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch (e) {}
    await new Promise(function (res) { setTimeout(res, 200); });
  }
  return null;
}

async function deezerArtistSongs(artistId) {
  const t = await deezerJson("https://api.deezer.com/artist/" + encodeURIComponent(artistId) + "/top?limit=10");
  const tracks = (t && t.data) || [];
  return tracks.map(function (x) { return { title: x.title, year: "", artist: (x.artist && x.artist.name) || "" }; });
}

async function deezerArtist(q) {
  const d = await deezerJson("https://api.deezer.com/search/artist?q=" + encodeURIComponent(q) + "&limit=5");
  const rs = (d && d.data) || [];
  if (!rs.length) return null;
  const qn = norm(q);
  const qt = tokens(q);
  if (!qt.length) return null;
  const cands = [];
  const seen = {};
  const add = function (a) { if (!a || !a.id || seen[a.id]) return; seen[a.id] = 1; cands.push(a); };
  for (const a of rs) { if (norm(a.name) === qn) add(a); }
  for (const a of rs) {
    const at = tokens(a.name);
    if (!at.length) continue;
    let covered = 0;
    for (const w of qt) {
      if (at.some(function (x) { return x === w || (w.length > 2 && x.indexOf(w) >= 0) || (x.length > 2 && w.indexOf(x) >= 0); })) covered++;
    }
    if (covered === qt.length) add(a);
  }
  if (!cands.length) return null;
  let best = null;
  for (let i = 0; i < Math.min(2, cands.length); i++) {
    const songs = await deezerArtistSongs(cands[i].id);
    if (!best || songs.length > best.songs.length) best = { id: cands[i].id, name: cands[i].name, songs: songs, src: "deezer" };
    if (songs.length >= 8) break;
  }
  if (!best || best.songs.length < 3) return null;
  return best;
}

async function artistTopSongs(name) {
  const d = await deezerJson("https://api.deezer.com/search/artist?q=" + encodeURIComponent(name) + "&limit=3");
  const rs = (d && d.data) || [];
  let best = null;
  for (const a of rs.slice(0, 2)) {
    const songs = await deezerArtistSongs(a.id);
    if (!best || songs.length > best.songs.length) best = { id: a.id, name: a.name, songs: songs, src: "deezer" };
    if (songs.length >= 8) break;
  }
  return best;
}

async function detectArtist(q) {
  const qt = tokens(q);
  if (!qt.length) return null;
  const qn = norm(q);
  const names = [];
  const seen = {};
  const addName = function (n) { const k = norm(n); if (!k || seen[k]) return; seen[k] = 1; names.push(n); };
  const d1 = await deezerJson("https://api.deezer.com/search/artist?q=" + encodeURIComponent(q) + "&limit=5");
  for (const a of ((d1 && d1.data) || [])) addName(a.name);
  if (!names.length) {
    const d2 = await appleJson("https://itunes.apple.com/search?term=" + encodeURIComponent(q) + "&entity=musicArtist&limit=5&country=eg");
    for (const a of ((d2 && d2.results) || [])) addName(a.artistName);
  }
  if (!names.length) return null;
  let best = null;
  for (const n of names.slice(0, 3)) {
    const nt = tokens(n);
    if (!nt.length) continue;
    const exact = norm(n) === qn;
    let covered = 0;
    for (const w of qt) {
      if (nt.some(function (x) { return x === w || (w.length > 2 && x.indexOf(w) >= 0) || (x.length > 2 && w.indexOf(x) >= 0); })) covered++;
    }
    const allCovered = covered === qt.length;
    const loose = qt.length >= 2 && qt.length <= nt.length;
    if (!exact && !allCovered && !loose) continue;
    const cand = await artistTopSongs(n);
    if (cand && (!best || cand.songs.length > best.songs.length)) best = cand;
    if (best && best.songs.length >= 8) break;
  }
  if (!best || best.songs.length < 5) return null;
  return best;
}

async function appleJson(url) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" } });
      if (r.ok) return await r.json();
    } catch (e) {}
    await new Promise(function (res) { setTimeout(res, 250); });
  }
  return null;
}

async function itunesNormalize(q) {
  const d = await appleJson("https://itunes.apple.com/search?term=" + encodeURIComponent(q) + "&entity=song&limit=5&country=eg");
  const rs = (d && d.results) || [];
  if (!rs.length) return null;
  const qt = tokens(q);
  let best = null, bestScore = -1;
  for (const it of rs) {
    const at = tokens(it.artistName);
    let sc = 0;
    for (const w of qt) {
      if (at.some(function (a) { return a === w || (w.length > 2 && a.indexOf(w) >= 0); })) sc += 1;
    }
    if (sc > bestScore) { bestScore = sc; best = it; }
  }
  if (!best) return null;
  return { title: best.trackName || "", artist: best.artistName || "" };
}

async function itunesArtistSongs(artistId) {
  const d = await appleJson("https://itunes.apple.com/lookup?id=" + encodeURIComponent(artistId) + "&entity=song&limit=25&country=eg");
  const rs = (d && d.results) || [];
  const out = [];
  const seen = {};
  for (const x of rs) {
    if (x.wrapperType !== "track" || !x.trackName) continue;
    const key = norm(x.trackName);
    if (seen[key]) continue;
    seen[key] = 1;
    out.push({ title: x.trackName, year: (x.releaseDate || "").slice(0, 4), artist: x.artistName || "" });
  }
  return out;
}

async function itunesArtist(q) {
  const d = await appleJson("https://itunes.apple.com/search?term=" + encodeURIComponent(q) + "&entity=musicArtist&limit=5&country=eg");
  const rs = (d && d.results) || [];
  if (!rs.length) return null;
  const qn = norm(q);
  const qt = tokens(q);
  if (!qt.length) return null;
  const official = await itunesNormalize(q);
  if (qt.length === 1 && official && norm(official.title) === qn) return null;
  const ot = official ? tokens(official.title) : [];
  let titleCover = 0;
  for (const w of qt) { if (ot.some(function (x) { return x === w; })) titleCover++; }
  if (qt.length > 1 && titleCover >= Math.floor(qt.length / 2)) return null;
  const cands = [];
  const seen = {};
  const add = function (a) { if (!a || !a.artistId || seen[a.artistId]) return; seen[a.artistId] = 1; cands.push(a); };
  for (const a of rs) { if (norm(a.artistName) === qn) add(a); }
  for (const a of rs) {
    const at = tokens(a.artistName);
    if (!at.length) continue;
    let covered = 0;
    for (const w of qt) {
      if (at.some(function (x) { return x === w || (w.length > 2 && x.indexOf(w) >= 0) || (x.length > 2 && w.indexOf(x) >= 0); })) covered++;
    }
    if (covered === qt.length) add(a);
  }
  if (official) {
    const target = norm(official.artist);
    for (const a of rs) {
      const an = norm(a.artistName);
      const at = tokens(a.artistName);
      if (an && (an === target || target.indexOf(an) >= 0 || an.indexOf(target) >= 0) && qt.length <= Math.max(1, at.length)) add(a);
    }
  }
  if (!cands.length) return null;
  let best = null;
  for (let i = 0; i < Math.min(3, cands.length); i++) {
    const songs = await itunesArtistSongs(cands[i].artistId);
    if (!best || songs.length > best.songs.length) best = { id: cands[i].artistId, name: cands[i].artistName, songs: songs, src: "itunes" };
    if (songs.length >= 8) break;
  }
  if (!best || best.songs.length < 3) {
    const tried = {};
    for (const c of cands) tried[c.artistId] = 1;
    let extra = 0;
    for (const a of rs) {
      if (extra >= 2) break;
      if (tried[a.artistId]) continue;
      tried[a.artistId] = 1;
      extra++;
      const songs = await itunesArtistSongs(a.artistId);
      if (!best || songs.length > best.songs.length) best = { id: a.artistId, name: a.artistName, songs: songs, src: "itunes" };
      if (songs.length >= 8) break;
    }
  }
  if (!best || best.songs.length < 3) return null;
  return best;
}

function artistButtons(songs) {
  const rows = [];
  for (let i = 0; i < Math.min(10, songs.length); i++) {
    const s = songs[i];
    const label = (i + 1) + ". " + String(s.title).slice(0, 36) + (s.year ? " (" + s.year + ")" : "");
    rows.push([{ text: label, callback_data: "i:" + i }]);
  }
  return { inline_keyboard: rows };
}

// ---------------- SoundCloud ----------------
async function scSearch(q) {
  const url = "https://api-v2.soundcloud.com/search/tracks?q=" + encodeURIComponent(q) + "&client_id=" + SC_CID + "&limit=10";
  try {
    const r = await fetch(url);
    if (!r.ok) return [];
    const d = await r.json();
    return d.collection || [];
  } catch (e) { return []; }
}
function scRank(items, qTokens, qNorm, maxDur) {
  const bad = ["cover", "karaoke", "instrumental", "remix", "rmx", "slowed", "reverb", "nightcore",
    "mashup", "edit", "dj", "tribute", "lofi", "8d",
    "\u062a\u0648\u0632\u064a\u0639", "\u0631\u064a\u0645\u0643\u0633", "\u0643\u0648\u0641\u0631"];
  const cands = [];
  for (const t of items) {
    const dur = Math.round((t.duration || 0) / 1000);
    if (dur < 60 || dur > (maxDur || 900)) continue;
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
    if (ratio <= 0) continue;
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
    .then(function (r) { return r.json(); }).catch(function () { return null; });
}
async function scTranscodings(trackId) {
  try {
    const meta = await (await fetch("https://api-v2.soundcloud.com/tracks/" + trackId + "?client_id=" + SC_CID)).json();
    const trs = (meta.media || {}).transcodings || [];
    const prog = trs.find(function (x) { return x.format && x.format.protocol === "progressive"; });
    const hls = trs.find(function (x) { return x.preset === "aac_160k"; })
      || trs.find(function (x) { return x.format && x.format.protocol === "hls"; })
      || trs[0];
    return { prog: prog, hls: hls };
  } catch (e) { return {}; }
}

async function scProgressiveUrl(trackId) {
  const t = await scTranscodings(trackId);
  if (!t.prog) return "";
  try {
    const r = await (await fetch(t.prog.url + "?client_id=" + SC_CID)).json();
    return (r && r.url) || "";
  } catch (e) { return ""; }
}

async function scAudioBytes(trackId) {
  const t = await scTranscodings(trackId);
  const tr = t.hls;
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
  if (segs.length > 38) return null;
  const urls = initUrl ? [initUrl].concat(segs) : segs;
  const parts = [];
  for (let i = 0; i < urls.length; i += 6) {
    const chunk = urls.slice(i, i + 6);
    const got = await Promise.all(chunk.map(async function (u) {
      try { return new Uint8Array(await (await fetch(u)).arrayBuffer()); } catch (e) { return null; }
    }));
    for (const g of got) { if (!g) return null; parts.push(g); }
  }
  const total = parts.reduce(function (n, p) { return n + p.length; }, 0);
  if (!total) return null;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

async function sendSoundCloud(env, chatId, track, extra) {
  const stC = await getSettings(env);
  const direct = await scProgressiveUrl(track.id);
  const bytes = direct ? null : await scAudioBytes(track.id);
  const dur = Math.round((track.duration || 0) / 1000);
  let title = String(track.title || "audio").slice(0, 120);
  let artist = String((track.user || {}).username || "Unknown").slice(0, 120);
  const dash = title.indexOf(" - ");
  if (dash > 1) {
    const a = title.slice(0, dash).trim();
    const b = title.slice(dash + 3).trim();
    if (a && b) {
      if (norm(artist).indexOf(norm(a)) >= 0) { title = b; }
      else { artist = a; title = b; }
    }
  }
  if (!direct && !bytes) {
    await logErr(env, "sc:null:" + track.id, "direct=0 bytes=null");
    LASTLINK = track.permalink_url || "";
    return false;
  }
  if (direct) {
    const payload = {
      chat_id: chatId, audio: direct, title: title, performer: artist,
      caption: stC.caption ? stC.caption : ("\u{1F3B5} " + title + "\n\u{1F464} " + artist),
    };
    if (dur) payload.duration = dur;
    if (extra) Object.assign(payload, extra);
    const res0 = await tg(env, "sendAudio", payload);
    if (res0 && res0.ok && res0.result && res0.result.audio) {
      LAST = { src: "sc", id: track.id };
      await bumpStats(env, { t: title, a: artist, src: "soundcloud" });
      return true;
    }
    if (res0 && res0.ok && res0.result && res0.result.message_id) {
      try { await tg(env, "deleteMessage", { chat_id: chatId, message_id: res0.result.message_id }); } catch (e) {}
    }
  }
  const fname = (artist + " - " + title).replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 90) + ".m4a";
  const fd = new FormData();
  fd.append("chat_id", String(chatId));
  fd.append("audio", new Blob([bytes], { type: "audio/mp4" }), fname);
  fd.append("title", title);
  fd.append("performer", artist);
  if (dur) fd.append("duration", String(dur));
  const art = track.artwork_url || (track.user || {}).avatar_url;
  if (art) {
    const artUrl = String(art).replace("-large", "-t500x500").replace("-crop", "-t500x500");
    try {
      const ar = await fetch(artUrl);
      if (ar.ok) {
        const buf = await ar.arrayBuffer();
        if (buf.byteLength > 1000 && buf.byteLength < 200000) {
          fd.append("thumbnail", new Blob([buf], { type: "image/jpeg" }), "cover.jpg");
        }
      }
    } catch (e) {}
  }
  fd.append("caption", stC.caption ? stC.caption : ("🎵 " + title + "\n👤 " + artist));
  if (extra) {
    if (extra.business_connection_id) fd.append("business_connection_id", extra.business_connection_id);
    if (extra.reply_parameters) fd.append("reply_parameters", JSON.stringify(extra.reply_parameters));
  }
  const r = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/sendAudio", { method: "POST", body: fd });
  let ok = false;
  try { ok = !!(await r.json()).ok; } catch (e) { ok = false; }
  if (ok) { LAST = { src: "sc", id: track.id }; await bumpStats(env, { t: title, a: artist, src: "soundcloud" }); }
  return ok;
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

// ---------------- resolution ----------------
async function resolveSong(env, chatId, official, rawQuery, extra, direct) {
  const st = await getSettings(env);
  const maxDur = st.maxDuration || 900;
  const lim = st.results || 3;
  const order = st.order === "jio" ? ["jio", "sc"] : ["sc", "jio"];

  const tryJio = async function () {
    if (!st.jio) return false;
    if (official && official.title) {
      try {
        const jr = await searchSongs((official.title + " " + official.artist).trim(), 10);
        const hit = jioStrict(jr, official.title, official.artist);
        if (hit && await sendSong(env, chatId, hit, extra)) return true;
      } catch (e) {}
    }
    if (rawQuery) {
      try {
        const raw = await searchSongs(rawQuery, 10);
        const loose = rankSongs(raw, rawQuery);
        if (loose.length === 1 || (direct && loose.length)) {
          if (await sendSong(env, chatId, loose[0], extra)) return true;
        } else if (loose.length > 1) {
          await tg(env, "sendMessage", Object.assign({ chat_id: chatId, text: "اختار الأغنية اللي تحبها:", reply_markup: jioButtons(loose.slice(0, lim)) }, extra || {}));
          return true;
        }
      } catch (e) {}
    }
    return false;
  };

  const trySc = async function () {
    if (!st.sc) return false;
    const queries = [];
    if (official && official.title) queries.push((official.title + " " + official.artist).trim());
    if (rawQuery) queries.push(rawQuery);
    for (const q of queries) {
      const items = await scSearch(q);
      const ranked = scRank(items, tokens(q), norm(q), maxDur);
      if (ranked.length === 1 || (direct && ranked.length)) {
        if (await sendSoundCloud(env, chatId, ranked[0], extra)) return true;
      } else if (ranked.length > 1) {
        await tg(env, "sendMessage", Object.assign({ chat_id: chatId, text: "اختار الأغنية اللي تحبها:", reply_markup: scButtons(ranked.slice(0, lim)) }, extra || {}));
        return true;
      }
    }
    return false;
  };

  LASTLINK = "";
  for (const src of order) {
    const done = src === "jio" ? await tryJio() : await trySc();
    if (done) return true;
  }
  if (LASTLINK) {
    await tg(env, "sendMessage", Object.assign({ chat_id: chatId, text: "مقدرتش أبعتها كملف صوت، بس دي على SoundCloud:\n" + LASTLINK }, extra || {}));
    return true;
  }
  return false;
}

function settingsText(st) {
  const res = st.results || 3;
  const order = st.order === "jio" ? "JioSaavn الأول" : "SoundCloud الأول";
  return "\u2699\uFE0F الإعدادات:\n" +
    "\uD83D\uDD22 عدد النتائج: " + res + "\n" +
    "\uD83D\uDD01 ترتيب المصادر: " + order + "\n" +
    "JioSaavn: " + (st.jio ? "\u2705 شغال" : "\u26D4\uFE0F متوقف") + "\n" +
    "SoundCloud: " + (st.sc ? "\u2705 شغال" : "\u26D4\uFE0F متوقف") + "\n" +
    "\u23F1 أقصى مدة: " + Math.round((st.maxDuration || 900) / 60) + " دقيقة\n" +
    "\uD83D\uDCDD الكابشن: " + (st.caption ? st.caption : "(مفيش)");
}

function settingsKeyboard(st) {
  const res = st.results || 3;
  const mark = function (v) { return res === v ? "\u2705 " : ""; };
  const ordJio = st.order === "jio";
  return {
    inline_keyboard: [
      [
        { text: mark(3) + "3", callback_data: "set:r3" },
        { text: mark(5) + "5", callback_data: "set:r5" },
        { text: mark(10) + "10", callback_data: "set:r10" },
      ],
      [
        { text: (ordJio ? "\u2705 " : "") + "JioSaavn الأول", callback_data: "set:o:jio" },
        { text: (ordJio ? "" : "\u2705 ") + "SoundCloud الأول", callback_data: "set:o:sc" },
      ],
      [
        { text: "JioSaavn: " + (st.jio ? "\u2705" : "\u26D4\uFE0F"), callback_data: "set:jio" },
        { text: "SoundCloud: " + (st.sc ? "\u2705" : "\u26D4\uFE0F"), callback_data: "set:sc" },
      ],
      [{ text: "\u23F1 أقصى مدة: " + Math.round((st.maxDuration || 900) / 60) + "د", callback_data: "set:dur" }],
      [
        { text: "\u270F\uFE0F تعديل الكابشن", callback_data: "set:cap:edit" },
        { text: "\u26D4\uFE0F إيقاف الكابشن", callback_data: "set:cap:off" },
      ],
    ],
  };
}

// ---------------- main ----------------
export default {
  async fetch(request, env) {
    if (request.method === "GET") {
      const uu = new URL(request.url);
      if (env.SETUP_KEY && uu.searchParams.get("k") === env.SETUP_KEY) {
        const op = uu.searchParams.get("op") || "info";
        if (op === "set") {
          const r = await tg(env, "setWebhook", {
            url: uu.searchParams.get("url") || "",
            allowed_updates: ["message", "callback_query", "business_connection", "business_message", "edited_business_message"],
            drop_pending_updates: false,
          });
          return new Response(JSON.stringify(r));
        }
        if (op === "dbg") {
          const q = uu.searchParams.get("q") || "";
          const out = { q: q };
          const r1 = await fetch("https://itunes.apple.com/search?term=" + encodeURIComponent(q) + "&entity=musicArtist&limit=5&country=eg");
          out.status = r1.status;
          let rs = [];
          try { const d = await r1.json(); rs = (d && d.results) || []; } catch (e) { out.jsonerr = String(e); }
          out.artists = rs.map(function (a) { return a.artistName + ":" + a.artistId; });
          out.official = await itunesNormalize(q);
          const a3 = await detectArtist(q);
          out.detect = a3 ? { name: a3.name, n: a3.songs.length, first: a3.songs.slice(0, 3).map(function (x) { return x.title; }) } : null;

          return new Response(JSON.stringify(out));
        }
        if (op === "log") {
          const out = [];
          try {
            const lst = await env.STATS.list({ prefix: "log:", limit: 20 });
            for (const k of (lst.keys || [])) out.push(await env.STATS.get(k.name));
          } catch (e) { out.push(String(e)); }
          return new Response(JSON.stringify(out));
        }
        if (op === "biz") {
          const out = { keys: [] };
          try {
            const lst = await env.STATS.list({ prefix: "biz:" });
            out.keys = (lst.keys || []).map(function (k) { return k.name; });
            out.records = [];
            for (const k of (lst.keys || [])) {
              out.records.push(await env.STATS.get(k.name));
            }
            if (out.keys.length) {
              const bcId = out.keys[0].slice(4);
              out.info = await tg(env, "getBusinessConnection", { business_connection_id: bcId });
            }
          } catch (e) { out.err = String(e); }
          return new Response(JSON.stringify(out));
        }
        if (op === "bizsend") {
          const bc = uu.searchParams.get("bc") || "";
          const chat = uu.searchParams.get("chat") || "";
          const txt = uu.searchParams.get("text") || "test";
          const r = await tg(env, "sendMessage", { business_connection_id: bc, chat_id: chat, text: txt });
          return new Response(JSON.stringify(r));
        }
        const r = await tg(env, "getWebhookInfo", {});
        return new Response(JSON.stringify(r));
      }
      return new Response("ok");
    }
    if (request.method !== "POST") return new Response("ok");
    SC_CID = (env && env.SC_CLIENT_ID) || "wWpjnJprPZHR7iMxKjkXiVEcOEGPrC6t";
    const OWNERS = String((env && env.OWNER_ID) || "").split(",").map(function (x) { return parseInt(x.trim(), 10); }).filter(Boolean);

    let u;
    try { u = await request.json(); } catch (e) { return new Response("ok"); }

    if (u.callback_query) {
      const cq = u.callback_query;
      try {
      await tg(env, "answerCallbackQuery", { callback_query_id: cq.id });
      const data = String(cq.data || "");
      const chatId = cq.message.chat.id;
      const bcId = cq.business_connection_id || (cq.message && cq.message.business_connection_id) || "";
      const cx = bcId ? { business_connection_id: bcId } : null;
      if (data.indexOf("set:") === 0) {
        const st = await getSettings(env);
        const key = data.slice(4);
        if (key === "sc") st.sc = !st.sc;
        else if (key === "jio") st.jio = !st.jio;
        else if (key === "dur") st.maxDuration = (st.maxDuration || 900) >= 900 ? 300 : (st.maxDuration || 300) + 300;
        else if (key === "r3") st.results = 3;
        else if (key === "r5") st.results = 5;
        else if (key === "r10") st.results = 10;
        else if (key === "o:jio") st.order = "jio";
        else if (key === "o:sc") st.order = "sc";
        else if (key === "cap:off") { delete st.caption; }
        else if (key === "cap:edit") {
          await tg(env, "sendMessage", { chat_id: chatId, text: "ابعت /caption <النص> والكابشن هيظهر تحت كل أغنية. /caption off لإيقافه." });
        }
        await putSettings(env, st);
        await tg(env, "editMessageText", {
          chat_id: chatId, message_id: cq.message.message_id,
          text: settingsText(st), reply_markup: settingsKeyboard(st),
        });
        return new Response("ok");
      }
      const tmp = await tg(env, "sendMessage", Object.assign({ chat_id: chatId, text: "\u23F3 بجيب الأغنية… (ممكن تاخد لحد ٢٠ ثانية)" }, cx || {}));
      const tmpId = tmp && tmp.result && tmp.result.message_id;
      const cleanup = async function () {
        if (tmpId) { try { await tg(env, "deleteMessage", Object.assign({ chat_id: chatId, message_id: tmpId }, cx || {})); } catch (e) {} }
      };
      if (data.indexOf("sc:") === 0) {
        const tr = await scTrackById(data.slice(3));
        let okSc = false;
        if (tr) okSc = await sendSoundCloud(env, chatId, tr, cx);
        if (!okSc) {
          await tg(env, "sendMessage", { chat_id: chatId, text: "مقدرتش أجيب الأغنية دي 🙏 جرّب واحدة تانية." + (LASTERR ? "\n(" + LASTERR + ")" : "") });
        }
        await cleanup();
        return new Response("ok");
      }
      if (data.indexOf("a:") === 0) {
        const parts = data.split(":");
        let src = "itunes", artistId = "", idx = 0;
        if (parts.length >= 4) { src = parts[1] || "itunes"; artistId = parts[2] || ""; idx = parseInt(parts[3] || "0", 10) || 0; }
        else { artistId = parts[1] || ""; idx = parseInt(parts[2] || "0", 10) || 0; }
        const songs = src === "deezer" ? await deezerArtistSongs(artistId) : await itunesArtistSongs(artistId);
        const song = songs[idx];
        if (song) {
          const okA = await resolveSong(env, chatId, { title: song.title, artist: song.artist }, song.title + " " + song.artist, cx, true);
          if (!okA) await tg(env, "sendMessage", Object.assign({ chat_id: chatId, text: "مقدرتش أجيب الأغنية دي 🙏 جرّب واحدة تانية." + (LASTERR ? "\n(" + LASTERR + ")" : "") }, cx || {}));
        } else {
          await tg(env, "sendMessage", Object.assign({ chat_id: chatId, text: "القائمة دي قديمة أو الأغنية مش موجودة 🙏 ابعت اسم المطرب تاني وأنا هجيبلك قائمة جديدة." }, cx || {}));
        }
        await cleanup();
        return new Response("ok");
      }
      const s = await songById(data.slice(2));
      if (s) await sendSong(env, chatId, s, cx);
      await cleanup();
      } catch (e) {
        await logErr(env, "cb:" + String(cq.data || ""), e);
        try { await tg(env, "sendMessage", { chat_id: cq.message.chat.id, text: "حصل خطأ وأنا بجيب الأغنية: " + String((e && e.message) || e).slice(0, 150) }); } catch (x) {}
      }
      return new Response("ok");
    }

    if (u.business_connection) {
      const bcon = u.business_connection;
      try {
        await env.STATS.put("biz:" + bcon.id, JSON.stringify({
          id: bcon.id,
          user_id: (bcon.user && bcon.user.id) || 0,
          user_chat_id: bcon.user_chat_id || 0,
          is_enabled: !!bcon.is_enabled,
          can_reply: (bcon.rights && bcon.rights.can_reply) || false,
          ts: Date.now(),
        }));
      } catch (e) {}
      return new Response("ok");
    }

    if (u.business_message) {
      const bm = u.business_message;
      const bc = bm.business_connection_id;
      try {
        if (bc) await env.STATS.put("biz:msg:" + bc, JSON.stringify({ bc: bc, chat_id: bm.chat.id, ts: Date.now() }), { expirationTtl: 2592000 });
      } catch (e) {}
      const btext = (bm.text || "").trim();
      const mt = btext.match(/^(?:\u064a\u0648\u062a|\/song|\/music|\/\u0627\u063a\u0646\u064a\u0629)\s+(.+)$/i);
      if (mt && bc) {
        const q = mt[1].trim();
        const extra = { business_connection_id: bc, reply_parameters: { message_id: bm.message_id } };
        const ck2 = "c:" + norm(q);
        let sentB = false;
        try {
          const cached = await env.STATS.get(ck2);
          if (cached) {
            const c = JSON.parse(cached);
            LAST = null;
            if (c.src === "sc" && c.id) {
              const tr = await scTrackById(c.id);
              if (tr && await sendSoundCloud(env, bm.chat.id, tr, extra)) sentB = true;
            } else if (c.song) {
              if (await sendSong(env, bm.chat.id, c.song, extra)) sentB = true;
            }
          }
        } catch (e) {}
        if (!sentB) {
          const official = await itunesNormalize(q);
          LAST = null;
          sentB = await resolveSong(env, bm.chat.id, official, q, extra, false);
          if (sentB && LAST) { try { await env.STATS.put(ck2, JSON.stringify(LAST), { expirationTtl: 600 }); } catch (e) {} }
        }
        if (!sentB) {
          await tg(env, "sendMessage", Object.assign({ chat_id: bm.chat.id, text: "معلش، ملقيتش الأغنية دي 🙏 جرّب اسم تاني." + (LASTERR ? "\n(" + LASTERR + ")" : "") }, extra));
        }
      }
      return new Response("ok");
    }

    const m = u.message;
    if (!m || !m.text) return new Response("ok");
    const chatId = m.chat.id;
    const fromId = (m.from && m.from.id) || 0;
    let text = m.text.trim();
    const ytM = text.match(/^(?:\u064a\u0648\u062a|\/song|\/music)\s+(.+)$/i);
    if (ytM) text = ytM[1].trim();
    const isOwner = OWNERS.indexOf(fromId) >= 0;
    await trackUser(env, m.from);
    const bans = await getBans(env);
    if (!isOwner && bans.indexOf(fromId) >= 0) {
      await tg(env, "sendMessage", { chat_id: chatId, text: "أنت محظور من استخدام البوت." });
      return new Response("ok");
    }

    if (text.indexOf("/start") === 0) {
      await tg(env, "sendMessage", {
        chat_id: chatId,
        text: "أهلاً 👋\nابعتلي اسم أي أغنية أو اسم مطرب وأنا هبعتهالك ملف صوتي جوه تليجرام.\nمثال: تملي معاك عمرو دياب — أو اكتب «عمرو دياب» وهعرضلك أشهر أغانيه.",
      });
      return new Response("ok");
    }
    if (text.indexOf("/help") === 0) {
      await tg(env, "sendMessage", {
        chat_id: chatId,
        text: "الطريقة:\n• اكتب اسم الأغنية أو أي كلمة منها.\n• أو اكتب اسم المطرب وهعرضلك ١٠ من أشهر أغانيه بأزرار.\n• لو فيه أكتر من نسخة، هتختار من ٣ أزرار.\n• الملف بيوصلك جوه تليجرام تسمعه وتحمّله.",
      });
      return new Response("ok");
    }
    if (text.indexOf("/id") === 0) {
      if (!isOwner) { await tg(env, "sendMessage", { chat_id: chatId, text: "الأمر ده للمالك بس." }); return new Response("ok"); }
      await tg(env, "sendMessage", { chat_id: chatId, text: "chat_id: " + chatId + "\nyour id: " + fromId });
      return new Response("ok");
    }
    if (text.indexOf("/stats") === 0) {
      if (!isOwner) { await tg(env, "sendMessage", { chat_id: chatId, text: "الأمر ده للمالك بس." }); return new Response("ok"); }
      const st = await readStats(env);
      let out = "📊 عدد الطلبات الناجحة: " + (st.count || 0);
      if (st.last && st.last.length) {
        out += "\n\nآخر ٥ أغاني:";
        for (const x of st.last) out += "\n• " + x.t + " — " + x.a + " (" + x.src + ")";
      }
      await tg(env, "sendMessage", { chat_id: chatId, text: out });
      return new Response("ok");
    }
    if (text.indexOf("/users") === 0) {
      if (!isOwner) { await tg(env, "sendMessage", { chat_id: chatId, text: "الأمر ده للمالك بس." }); return new Response("ok"); }
      const users = await getUsers(env);
      let out = "👥 عدد المستخدمين: " + users.length;
      const last = users.slice(-5).reverse();
      if (last.length) {
        out += "\n\nآخرهم:";
        for (const x of last) out += "\n• " + (x.name || "-") + " — " + x.id;
      }
      await tg(env, "sendMessage", { chat_id: chatId, text: out });
      return new Response("ok");
    }
    if (text.indexOf("/ban") === 0) {
      if (!isOwner) { await tg(env, "sendMessage", { chat_id: chatId, text: "الأمر ده للمالك بس." }); return new Response("ok"); }
      const id = parseInt(text.split(/\s+/)[1] || "0", 10);
      if (!id) { await tg(env, "sendMessage", { chat_id: chatId, text: "استخدم: /ban <id>" }); return new Response("ok"); }
      const b = await getBans(env);
      if (b.indexOf(id) < 0) b.push(id);
      await putBans(env, b);
      await tg(env, "sendMessage", { chat_id: chatId, text: "🚫 اتحظر: " + id });
      return new Response("ok");
    }
    if (text.indexOf("/unban") === 0) {
      if (!isOwner) { await tg(env, "sendMessage", { chat_id: chatId, text: "الأمر ده للمالك بس." }); return new Response("ok"); }
      const id = parseInt(text.split(/\s+/)[1] || "0", 10);
      const b = (await getBans(env)).filter(function (x) { return x !== id; });
      await putBans(env, b);
      await tg(env, "sendMessage", { chat_id: chatId, text: "✅ اتشال الحظر عن: " + id });
      return new Response("ok");
    }
    if (text.indexOf("/broadcast") === 0) {
      if (!isOwner) { await tg(env, "sendMessage", { chat_id: chatId, text: "الأمر ده للمالك بس." }); return new Response("ok"); }
      const msgText = text.replace("/broadcast", "").trim();
      if (!msgText) { await tg(env, "sendMessage", { chat_id: chatId, text: "استخدم: /broadcast <رسالة>" }); return new Response("ok"); }
      const users = await getUsers(env);
      let sent = 0;
      for (const x of users) {
        const r = await tg(env, "sendMessage", { chat_id: x.id, text: msgText });
        if (r && r.ok) sent++;
      }
      await tg(env, "sendMessage", { chat_id: chatId, text: "📣 اتبعتت لـ " + sent + " من " + users.length });
      return new Response("ok");
    }
    if (text.indexOf("/caption") === 0) {
      if (!isOwner) { await tg(env, "sendMessage", { chat_id: chatId, text: "الأمر ده للمالك بس." }); return new Response("ok"); }
      const st = await getSettings(env);
      const val = text.replace("/caption", "").trim();
      if (!val) {
        await tg(env, "sendMessage", { chat_id: chatId, text: "الكابشن الحالي: " + (st.caption ? st.caption : "(مفيش)") + "\nاستخدم /caption <النص> أو /caption off" });
        return new Response("ok");
      }
      if (val === "off") { delete st.caption; await putSettings(env, st); await tg(env, "sendMessage", { chat_id: chatId, text: "✅ اتشال الكابشن." }); return new Response("ok"); }
      st.caption = val;
      await putSettings(env, st);
      await tg(env, "sendMessage", { chat_id: chatId, text: "✅ الكابشن بقى: " + val });
      return new Response("ok");
    }
    if (text.indexOf("/settings") === 0) {
      if (!isOwner) { await tg(env, "sendMessage", { chat_id: chatId, text: "الأمر ده للمالك بس." }); return new Response("ok"); }
      const st = await getSettings(env);
      const kb = settingsKeyboard(st);
      await tg(env, "sendMessage", { chat_id: chatId, text: settingsText(st), reply_markup: kb });
      return new Response("ok");
    }
    if (text.charAt(0) === "/") {
      await tg(env, "sendMessage", { chat_id: chatId, text: "ابعتلي اسم الأغنية أو اسم المطرب وأنا هجيبهالك 🎵" });
      return new Response("ok");
    }

    // artist name -> list of top songs
    const artist = await detectArtist(text);
    if (artist) {
      const songs = artist.songs || [];
      if (songs.length) {
        const title = "أشهر أغاني " + artist.name + ":";
        const kb = artistButtons(songs);
        // stash the artist id in callback data by prefixing index with artist id
        kb.inline_keyboard = kb.inline_keyboard.map(function (row, i) {
          return [{ text: row[0].text, callback_data: "a:" + (artist.src || "itunes") + ":" + artist.id + ":" + i }];
        });
        await tg(env, "sendMessage", { chat_id: chatId, text: title, reply_markup: kb });
        return new Response("ok");
      }
    }

    const ck = "c:" + norm(text);
    try {
      const cached = await env.STATS.get(ck);
      if (cached) {
        const c = JSON.parse(cached);
        LAST = null;
        if (c.src === "sc" && c.id) {
          const tr = await scTrackById(c.id);
          if (tr && await sendSoundCloud(env, chatId, tr)) return new Response("ok");
        }
        if (c.song) {
          if (await sendSong(env, chatId, c.song)) return new Response("ok");
        }
      }
    } catch (e) {}
    const official = await itunesNormalize(text);
    LAST = null;
    const ok = await resolveSong(env, chatId, official, text);
    if (ok && LAST) { try { await env.STATS.put(ck, JSON.stringify(LAST), { expirationTtl: 600 }); } catch (e) {} }
    if (!ok) await tg(env, "sendMessage", { chat_id: chatId, text: "معلش، ملقيتش حاجة بالاسم ده 🙏 جرّب اسم تاني." });
    return new Response("ok");
  },
};
