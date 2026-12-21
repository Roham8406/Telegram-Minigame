import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import express from "express";
import { Bot, InlineKeyboard } from "grammy";
import { parse as parseToml } from "smol-toml";
import { initDb, pool } from "./db.js";
import dns from "node:dns";
import { readFileSync } from "node:fs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GAMES_DIR = path.resolve(__dirname, "../games");
const PUBLIC_DIR = path.resolve(__dirname, "../public");

const LOCAL_TG_SDK_PATH = path.join(PUBLIC_DIR, "telegram-web-app.js");
const HAFEZ_GHAZALS_PATH = path.resolve(__dirname, "../data/hafez_ghazals.json");

let HAFEZ_GHAZALS = [];
try {
  const raw = JSON.parse(readFileSync(HAFEZ_GHAZALS_PATH, "utf8"));
  if (Array.isArray(raw)) HAFEZ_GHAZALS = raw;
  console.log("[init] loaded Hafez ghazals:", HAFEZ_GHAZALS.length);
} catch (err) {
  console.warn("[init] could not load hafez_ghazals.json:", err.message);
}

function pickRandomGhazal() {
  if (!HAFEZ_GHAZALS.length) {
    return "الا یا ایها الساقی ادر کاسا و ناولها\nکه عشق آسان نمود اول ولی افتاد مشکل‌ها";
  }
  const g = HAFEZ_GHAZALS[Math.floor(Math.random() * HAFEZ_GHAZALS.length)];
  const lines = Array.isArray(g.lines) ? g.lines.join("\n") : String(g.text || "");
  return `${g.title ? g.title + "\n\n" : ""}${lines}`;
}

dns.setDefaultResultOrder("ipv4first");



function getTgSdkSrc() {
  return fs.existsSync(LOCAL_TG_SDK_PATH)
    ? "/telegram-web-app.js"
    : "https://telegram.org/js/telegram-web-app.js";
}

const TG_INIT_BRIDGE_JS = `(function () {
  if (window.__tgInitBridgeLoaded) return;
  window.__tgInitBridgeLoaded = true;

  function readFromHash() {
    try {
      var hash = window.location.hash || "";
      if (!hash) return "";
      var parts = hash.replace(/^#/, "").split("&");
      for (var i = 0; i < parts.length; i++) {
        var eq = parts[i].indexOf("=");
        var k = eq === -1 ? parts[i] : parts[i].slice(0, eq);
        if (k === "tgWebAppData") {
          var v = eq === -1 ? "" : parts[i].slice(eq + 1);
          try { return decodeURIComponent(v); } catch (e) { return v; }
        }
      }
      return "";
    } catch (e) {
      return "";
    }
  }

  function readFromSession(key) {
    try { return sessionStorage.getItem(key) || ""; } catch (e) { return ""; }
  }

  function readFromTgSession() {
    try {
      var raw = sessionStorage.getItem("__telegram__initParams");
      if (!raw) return "";
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed.tgWebAppData === "string") ? parsed.tgWebAppData : "";
    } catch (e) {
      return "";
    }
  }

  var sdkPresent = !!(window.Telegram && window.Telegram.WebApp);
  var tg = sdkPresent ? window.Telegram.WebApp : null;
  var sdkInit = (tg && typeof tg.initData === "string") ? tg.initData : "";
  var hashRaw = window.location.hash || "";
  var fromHash = readFromHash();
  var fromSS = readFromSession("__tg_init_data");
  var fromTgSS = readFromTgSession();
  var rootH = readFromSession("__tg_root_hash") || "?";

  var recovered = sdkInit || fromHash || fromSS || fromTgSS || "";
  if (recovered) {
    try { sessionStorage.setItem("__tg_init_data", recovered); } catch (e) {}
  }

  // Leave working phones completely untouched
  if (sdkInit) return;

  var source = fromHash ? "hash" : fromSS ? "ss" : fromTgSS ? "tgss" : "none";
  var diag = "sdk=" + (sdkPresent ? 1 : 0)
    + ";sdkInit=0"
    + ";rootH=" + rootH
    + ";hash=" + (hashRaw ? 1 : 0)
    + ";hData=" + (fromHash ? 1 : 0)
    + ";ss=" + (fromSS ? 1 : 0)
    + ";tgss=" + (fromTgSS ? 1 : 0)
    + ";src=" + source;

  if (recovered) {
    var parsedUser = null;
    var startParam = "";
    try {
      var p = new URLSearchParams(recovered);
      var u = p.get("user");
      if (u) parsedUser = JSON.parse(u);
      startParam = p.get("start_param") || "";
    } catch (e) {}

    var fallbackUnsafe = {
      user: parsedUser || undefined,
      start_param: startParam || undefined,
    };

    if (!window.Telegram) window.Telegram = {};
    if (!window.Telegram.WebApp) {
      window.Telegram.WebApp = {
        initData: recovered,
        initDataUnsafe: fallbackUnsafe,
        ready: function () {},
        expand: function () {},
      };
    } else {
      try {
        var d1 = Object.getOwnPropertyDescriptor(window.Telegram.WebApp, "initData");
        if (!d1 || d1.configurable || d1.writable) {
          Object.defineProperty(window.Telegram.WebApp, "initData", {
            value: recovered,
            configurable: true,
          });
        }
      } catch (e) {}
      try {
        var d2 = Object.getOwnPropertyDescriptor(window.Telegram.WebApp, "initDataUnsafe");
        if ((!d2 || d2.configurable || d2.writable) && fallbackUnsafe.user) {
          Object.defineProperty(window.Telegram.WebApp, "initDataUnsafe", {
            value: fallbackUnsafe,
            configurable: true,
          });
        }
      } catch (e) {}
    }
  }

  if (typeof window.fetch === "function") {
    var origFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      try {
        var url = typeof input === "string" ? input : (input && input.url) || "";
        if (url.indexOf("/api/updates") !== -1) {
          var opts = init ? Object.assign({}, init) : {};
          var headers = new Headers(opts.headers || (input && input.headers) || undefined);
          if (!headers.get("X-Telegram-Init-Data") && recovered) {
            headers.set("X-Telegram-Init-Data", recovered);
          }
          headers.set("X-Tg-Diag", diag);
          opts.headers = headers;
          return origFetch(input, opts);
        }
      } catch (e) {}
      return origFetch(input, init);
    };
  }
})();`;

const {
  BOT_TOKEN,
  BOT_USERNAME,
  MINI_APP_SHORT_NAME = "play",
  TELEGRAM_PROXY_URL = "https://api.telegram.org",
  ADMIN_IDS = "",
  ADMIN_PASSWORD_HASH,
  PORT = 3000,
} = process.env;

if (!BOT_TOKEN || !BOT_USERNAME || !ADMIN_PASSWORD_HASH) {
  throw new Error("BOT_TOKEN, BOT_USERNAME, and ADMIN_PASSWORD_HASH must be set in .env");
}

const CLEAN_BOT_USERNAME = BOT_USERNAME.replace(/^@+/, "").trim();
const CLEAN_SHORT_NAME = MINI_APP_SHORT_NAME.replace(/^\/+|\/+$/g, "").trim();
const TELEGRAM_API_BASE = TELEGRAM_PROXY_URL.replace(/\/+$/, "");




const ALLOWED_ADMINS = new Set(
  ADMIN_IDS.split(",")
    .map((id) => Number(id.trim()))
    .filter((id) => Number.isInteger(id) && id > 0)
);

console.log("[init] TELEGRAM_API_BASE:", TELEGRAM_API_BASE);

const bot = new Bot(BOT_TOKEN, {
  client: {
    apiRoot: TELEGRAM_API_BASE,
    fetch: (url, init = {}) => {
      const headers = new Headers(init.headers || {});
      headers.set("Connection", "close");
      return fetch(url, {
        ...init,
        headers,
        signal: init.signal || AbortSignal.timeout(15000),
      });
    },
  },
});

bot.catch((err) => {
  console.error("[bot.catch] error:", err?.error || err);
});

const app = express();

app.use(express.json({ limit: "2mb" }));
app.use(express.static(PUBLIC_DIR));
app.get("/tg-init-bridge.js", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.type("application/javascript").send(TG_INIT_BRIDGE_JS);
});

app.get(["/play/:slug/", "/play/:slug/index.html"], (req, res, next) => {
  const slug = String(req.params.slug || "");
  if (!/^[a-z0-9-]+$/.test(slug)) return next();

  const indexPath = path.resolve(GAMES_DIR, slug, "index.html");
  if (
    !indexPath.startsWith(GAMES_DIR + path.sep) ||
    !fs.existsSync(indexPath) ||
    !fs.statSync(indexPath).isFile()
  ) {
    return next();
  }

  let html = fs.readFileSync(indexPath, "utf8");
  if (fs.existsSync(LOCAL_TG_SDK_PATH)) {
    html = html.replace(
      /https:\/\/telegram\.org\/js\/telegram-web-app\.js/gi,
      "/telegram-web-app.js"
    );
  }
  if (!html.includes("/tg-init-bridge.js")) {
    if (/<script\b[^>]*\bsrc=["']\/telegram-webxdc-shim\.js["'][^>]*>/i.test(html)) {
      html = html.replace(
        /<script\b[^>]*\bsrc=["']\/telegram-webxdc-shim\.js["'][^>]*>/i,
        (match) => `<script src="/tg-init-bridge.js"></script>\n${match}`
      );
    } else if (/<head[^>]*>/i.test(html)) {
      html = html.replace(
        /<head[^>]*>/i,
        (m) => `${m}\n<script src="/tg-init-bridge.js"></script>`
      );
    } else {
      html = `<script src="/tg-init-bridge.js"></script>\n${html}`;
    }
  }

  res.set("Cache-Control", "no-store");
  return res.type("html").send(html);
});
app.use("/play", express.static(GAMES_DIR));
app.get(["/webxdc.js", "/play/:slug/webxdc.js"], (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "telegram-webxdc-shim.js"));
});

function getSlugFromRequest(req) {
  const playMatch = req.path.match(/^\/play\/([a-z0-9-]+)\//);
  if (playMatch) return playMatch[1];

  const referer = req.get("referer") || "";
  const refMatch = referer.match(/\/play\/([a-z0-9-]+)\//);
  if (refMatch) return refMatch[1];

  const cookieHeader = req.get("cookie") || "";
  const cookieMatch = cookieHeader.match(/(?:^|;\s*)webxdc_slug=([a-z0-9-]+)/);
  if (cookieMatch) return cookieMatch[1];

  return null;
}

// Fallback asset resolver for games using root-relative paths (/__mint__/..., /assets/...)
app.use((req, res, next) => {
  if (req.method !== "GET" || req.path === "/" || req.path.startsWith("/api/")) {
    return next();
  }

  const slug = getSlugFromRequest(req);
  if (slug) {
    const playPrefix = `/play/${slug}/`;
    const relPath = req.path.startsWith(playPrefix)
      ? req.path.slice(playPrefix.length)
      : req.path.replace(/^\/+/, "");

    const gameRoot = path.resolve(GAMES_DIR, slug);
    for (const candidateRel of [relPath, path.join("__mint__", relPath)]) {
      const candidate = path.resolve(gameRoot, candidateRel);
      if (
        candidate.startsWith(gameRoot + path.sep) &&
        fs.existsSync(candidate) &&
        fs.statSync(candidate).isFile()
      ) {
        return res.sendFile(candidate);
      }
    }
  }

  next();
});

function verifyInitData(initData, meta = "") {
  if (!initData) {
    console.warn(`[auth] 401 empty initData ${meta}`);
    return null;
  }

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) {
    console.warn(`[auth] 401 missing hash keys=${Array.from(params.keys()).join(",")} ${meta}`);
    return null;
  }

  params.delete("hash");
  const dataCheckString = Array.from(params.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");

  const secretKey = crypto
    .createHmac("sha256", "WebAppData")
    .update(BOT_TOKEN)
    .digest();

  const computedHash = crypto
    .createHmac("sha256", secretKey)
    .update(dataCheckString)
    .digest("hex");

  if (computedHash !== hash) {
    // Check strictly for diagnostics whether raw decodeURIComponent (preserving '+') would have matched
    let rawMatches = false;
    try {
      const rawCheck = initData
        .split("&")
        .map((part) => {
          const i = part.indexOf("=");
          return [
            decodeURIComponent(i === -1 ? part : part.slice(0, i)),
            decodeURIComponent(i === -1 ? "" : part.slice(i + 1)),
          ];
        })
        .filter(([k]) => k !== "hash")
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => `${k}=${v}`)
        .join("\n");
      const rawHash = crypto
        .createHmac("sha256", secretKey)
        .update(rawCheck)
        .digest("hex");
      rawMatches = rawHash === hash;
    } catch {}

    console.warn(
      `[auth] 401 hash_mismatch keys=${Array.from(params.keys()).join(",")} len=${initData.length} hasPlus=${initData.includes("+")} rawMatches=${rawMatches} auth_date=${params.get("auth_date")} ${meta}`
    );
    return null;
  }

  const userJson = params.get("user");
  if (!userJson) {
    console.warn(`[auth] 401 missing user keys=${Array.from(params.keys()).join(",")} ${meta}`);
    return null;
  }

  try {
    return JSON.parse(userJson);
  } catch {
    console.warn(`[auth] 401 bad_user_json ${meta}`);
    return null;
  }
}

function slugify(str) {
  return (
    str
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || `game-${Date.now()}`
  );
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function unpackXdcBuffer(buffer, originalFileName, customTitle = "", existingSlug = null) {
  const zip = new AdmZip(buffer);

  let title = (customTitle || "").trim();
  if (!title) {
    title = originalFileName.replace(/\.xdc$/i, "");
    const manifestEntry = zip.getEntry("manifest.toml");
    if (manifestEntry) {
      try {
        const parsed = parseToml(manifestEntry.getData().toString("utf8"));
        if (parsed.name) title = String(parsed.name);
      } catch {
        // Fallback to filename
      }
    }
  }

  const slug = existingSlug || `${slugify(title)}-${crypto.randomBytes(3).toString("hex")}`;
  const targetDir = path.join(GAMES_DIR, slug);

  // Prevent Zip-Slip path traversal
  for (const entry of zip.getEntries()) {
    const resolvedPath = path.resolve(targetDir, entry.entryName);
    if (resolvedPath !== targetDir && !resolvedPath.startsWith(targetDir + path.sep)) {
      throw new Error("Unsafe file path detected inside .xdc archive");
    }
  }

  if (existingSlug && targetDir.startsWith(GAMES_DIR + path.sep)) {
    fs.rmSync(targetDir, { recursive: true, force: true });
  }

  fs.mkdirSync(targetDir, { recursive: true });
  zip.extractAllTo(targetDir, true);

  const indexPath = path.join(targetDir, "index.html");
  if (!fs.existsSync(indexPath)) {
    throw new Error("Invalid .xdc archive: missing index.html");
  }

  let html = fs.readFileSync(indexPath, "utf8");
  html = html.replace(/\s+crossorigin(?:=["'][^"']*["'])?/gi, "");
  html = html.replace(
    /<script\b[^>]*\bsrc=["'](?:\.\/|\/)?webxdc\.js["'][^>]*>\s*<\/script>/gi,
    ""
  );

  const hasRootRelative = /(?:href|src|data-src)=["']\/(?!\/|play\/|telegram-webxdc-shim\.js|webxdc\.js)/i.test(html);
  if (hasRootRelative) {
    html = html.replace(
      /(href|src|data-src)=["']\/(?!\/|play\/|telegram-webxdc-shim\.js|webxdc\.js)/gi,
      '$1="'
    );
  }

  const baseTag = hasRootRelative ? `<base href="/play/${slug}/">` : "";
  const injection = `
    ${baseTag}
    <script src="https://telegram.org/js/telegram-web-app.js"></script>
    <script src="/telegram-webxdc-shim.js"></script>
  `;

  if (html.includes("<head>")) {
    html = html.replace("<head>", `<head>${injection}`);
  } else {
    html = `${injection}\n${html}`;
  }

  html = html.replace(
    /(data-src=["']|System\.import\(\s*["'])(?!\.\/|\/|https?:)/gi,
    "$1./"
  );
  fs.writeFileSync(indexPath, html, "utf8");

  return { slug, title };
}


async function renderCardText(title, sessionKey) {
  const { rows } = await pool.query(
    `SELECT user_name, score
     FROM scores
     WHERE session_key = $1
     ORDER BY score DESC
     LIMIT 10`,
    [sessionKey]
  );

  const medals = ["🥇", "🥈", "🥉"];
  let text = `🎮 <b>${escapeHtml(title)}</b>\n`;

  if (rows.length === 0) {
    text += `\n<i>No scores recorded yet. Tap Play to set the first record!</i>`;
  } else {
    text += `\n<b>🏆 Group Leaderboard:</b>\n`;
    rows.forEach((row, idx) => {
      const prefix = medals[idx] || `${idx + 1}.`;
      text += `${prefix} ${escapeHtml(row.user_name)} — <b>${row.score}</b>\n`;
    });
  }

  return text;
}

function buildPlayKeyboard(sessionKey) {
  const base = CLEAN_SHORT_NAME
    ? `https://t.me/${CLEAN_BOT_USERNAME}/${CLEAN_SHORT_NAME}`
    : `https://t.me/${CLEAN_BOT_USERNAME}`;
  const directLink = `${base}?startapp=${encodeURIComponent(sessionKey)}`;
  return new InlineKeyboard().url("🕹 Play Game", directLink);
}

const PB_MODES = {
  off: {
    label: "Off (No personal best announcements)",
    short: "Off",
  },
  always: {
    label: "Always (Every personal best)",
    short: "Always",
  },
  top_quarter: {
    label: "Top 25% Only (First winning quarter)",
    short: "Top 25%",
  },
  rank_change: {
    label: "Rank Up Only (Only when rank improves)",
    short: "Rank Up",
  },
  rank_and_quarter: {
    label: "Rank Up + Top 25% (Both required)",
    short: "Rank Up + Top 25%",
  },
};

async function getChatPbMode(chatId) {
  const { rows } = await pool.query(
    `SELECT pb_mode FROM chat_settings WHERE chat_id = $1`,
    [chatId]
  );
  const mode = rows[0]?.pb_mode;
  return PB_MODES[mode] ? mode : "always";
}

async function setChatPbMode(chatId, mode) {
  if (!PB_MODES[mode]) throw new Error("Invalid pb_mode");
  await pool.query(
    `INSERT INTO chat_settings (chat_id, pb_mode, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (chat_id)
     DO UPDATE SET pb_mode = EXCLUDED.pb_mode, updated_at = NOW()`,
    [chatId, mode]
  );
}

async function canConfigureGroup(ctx) {
  const userId = ctx.from?.id;
  if (!userId) return false;
  if (ALLOWED_ADMINS.has(userId)) return true;
  if (ctx.chat?.type === "private") return true;
  try {
    const member = await ctx.getChatMember(userId);
    return member.status === "creator" || member.status === "administrator";
  } catch {
    return false;
  }
}

function buildPbModeKeyboard(activeMode) {
  const kb = new InlineKeyboard();
  for (const [key, meta] of Object.entries(PB_MODES)) {
    const prefix = key === activeMode ? "✅ " : "";
    kb.text(`${prefix}${meta.short}`, `pbmode:${key}`).row();
  }
  return kb;
}

bot.command("pbmode", async (ctx) => {
  if (!(await canConfigureGroup(ctx))) {
    return ctx.reply("⛔ Only the group owner or admins can change personal best settings.");
  }
  const current = await getChatPbMode(ctx.chat.id);
  await ctx.reply(
    `⚙️ <b>Personal Best Announcement Mode</b>\nCurrent: <b>${PB_MODES[current].label}</b>\n\nChoose when 🔥 Personal Best messages should be sent in this group:`,
    {
      parse_mode: "HTML",
      reply_markup: buildPbModeKeyboard(current),
    }
  );
});

bot.callbackQuery(/^pbmode:([a-z_]+)$/, async (ctx) => {
  const mode = ctx.match[1];
  if (!PB_MODES[mode]) {
    return ctx.answerCallbackQuery({ text: "Invalid option.", show_alert: true });
  }
  if (!(await canConfigureGroup(ctx))) {
    return ctx.answerCallbackQuery({
      text: "Only the group owner or admins can change this setting.",
      show_alert: true,
    });
  }

  await setChatPbMode(ctx.chat.id, mode);
  await ctx.answerCallbackQuery({ text: `Set to: ${PB_MODES[mode].short}` });
  await ctx.editMessageText(
    `⚙️ <b>Personal Best Announcement Mode</b>\nCurrent: <b>${PB_MODES[mode].label}</b>\n\nChoose when 🔥 Personal Best messages should be sent in this group:`,
    {
      parse_mode: "HTML",
      reply_markup: buildPbModeKeyboard(mode),
    }
  ).catch(() => {});
});

async function sendAnnouncementWithRetry(chatId, text, replyToMessageId, attempt = 1) {
  try {
    await bot.api.sendMessage(chatId, text, {
      parse_mode: "HTML",
      reply_parameters: replyToMessageId
        ? { message_id: Number(replyToMessageId) }
        : undefined,
    });
  } catch (err) {
    const desc = String(err?.description || err?.message || err);
    // If the replied-to message was deleted/unreplyable, resend without reply_parameters
    if (replyToMessageId && desc.toLowerCase().includes("message to be replied not found")) {
      return sendAnnouncementWithRetry(chatId, text, null, attempt);
    }
    if (attempt < 3) {
      const retryMatch = desc.match(/retry after (\d+)/i);
      const waitMs = retryMatch ? (Number(retryMatch[1]) + 1) * 1000 : attempt * 1500;
      setTimeout(() => {
        sendAnnouncementWithRetry(chatId, text, replyToMessageId, attempt + 1);
      }, waitMs);
    } else {
      console.error(`Failed to send announcement after 3 attempts (chat=${chatId}):`, desc);
    }
  }
}

// 1. Handle .xdc document uploads (restricted to ALLOWED_ADMINS)
async function downloadFileInChunks(fileUrl, expectedSize, fileName) {
  const CHUNK_SIZE = 64 * 1024; // 64 KB
  const MAX_RETRIES = 3;

  // Fallback to single fetch if file is tiny or size is unknown
  if (!expectedSize || expectedSize <= CHUNK_SIZE) {
    const res = await fetch(fileUrl, {
      headers: { Connection: "close" },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }

  const chunks = [];
  let offset = 0;

  while (offset < expectedSize) {
    const end = Math.min(offset + CHUNK_SIZE - 1, expectedSize - 1);
    let chunkBuf = null;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const res = await fetch(fileUrl, {
          headers: {
            Range: `bytes=${offset}-${end}`,
            Connection: "close",
          },
          signal: AbortSignal.timeout(12000),
        });

        if (res.status === 200) {
          // Server ignored Range and returned the full file
          return Buffer.from(await res.arrayBuffer());
        }
        if (res.status !== 206) {
          throw new Error(`Unexpected status ${res.status}`);
        }

        chunkBuf = Buffer.from(await res.arrayBuffer());
        break;
      } catch (err) {
        console.warn(`[xdc] chunk ${offset}-${end} attempt ${attempt} failed:`, err.message);
        if (attempt === MAX_RETRIES) throw err;
        await new Promise((r) => setTimeout(r, attempt * 1000));
      }
    }

    chunks.push(chunkBuf);
    offset += chunkBuf.length;

    if (expectedSize > 1024 * 1024 && (offset % (512 * 1024) < CHUNK_SIZE || offset >= expectedSize)) {
      const pct = Math.min(100, (offset / expectedSize) * 100).toFixed(1);
      console.log(`[xdc] progress ${fileName}: ${(offset / 1048576).toFixed(2)}/${(expectedSize / 1048576).toFixed(2)} MB (${pct}%)`);
    }
  }

  return Buffer.concat(chunks, offset);
}

bot.on("message", async (ctx, next) => {
  const incoming = ctx.message;
  if (incoming && ctx.chat && (incoming.text || incoming.caption)) {
    const body = String(incoming.text || incoming.caption || "").trim();
    const from = incoming.from || {};
    const senderName = [from.first_name, from.last_name].filter(Boolean).join(" ") || "Unknown";
    pool.query(
      `INSERT INTO chat_messages
        (chat_id, message_id, sender_id, sender_name, sender_username, text, reply_to_message_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (chat_id, message_id) DO NOTHING`,
      [
        ctx.chat.id,
        incoming.message_id,
        from.id || null,
        senderName,
        from.username || null,
        body,
        incoming.reply_to_message?.message_id || null,
      ]
    ).catch((err) => console.error("[msglog] insert failed:", err?.message || err));
  }


  const msgObj = ctx.message;
  const replyTo = msgObj?.reply_to_message;
  const targetUsername = replyTo?.from?.username?.toLowerCase();
  const senderText = String(msgObj?.text || msgObj?.caption || "");

  const isReplyToTarget = targetUsername === "mirsalarus";
  const mentionsTarget = /(?:^|[^a-z0-9_])@mirsalarus(?=$|[^a-z0-9_])/i.test(senderText);
  const hasFalKeyword = /فاااال/.test(senderText);

  if ((isReplyToTarget || mentionsTarget) && hasFalKeyword) {
    const ghazalText = pickRandomGhazal();
    const reply =
      `🍉 یلدات مبارک! شب یلدا را شاد و خجسته باد.\n\n` +
      `<b>فال حافظ:</b>\n` +
      `${escapeHtml(ghazalText)}`;
    await ctx.reply(reply, {
      parse_mode: "HTML",
      reply_parameters: { message_id: msgObj.message_id },
    }).catch((err) => {
      console.error("[yalda] failed to send ghazal:", err?.message || err);
    });
  }
  return next();
});



bot.on("message:document", async (ctx) => {
  const doc = ctx.message.document;
  console.log("[xdc] received document:", doc.file_name, "size:", doc.file_size, "from:", ctx.from?.id, "chat:", ctx.chat?.id);
  if (!doc.file_name || !doc.file_name.toLowerCase().endsWith(".xdc")) {
    console.log("[xdc] skipped non-.xdc document:", doc.file_name);
    return;
  }

  const senderId = ctx.from?.id;
  if (!senderId || !ALLOWED_ADMINS.has(senderId)) {
    console.log("[xdc] rejected non-admin sender:", senderId);
    return ctx.reply("⛔ Only configured bot admins can upload new .xdc games.");
  }

  const statusMsg = await ctx.reply("⏳ Unpacking Delta Chat game (.xdc)...");
  console.log("[xdc] status message sent, id:", statusMsg.message_id);

  try {
    console.log("[xdc] calling ctx.getFile()...");
    const file = await Promise.race([
      ctx.getFile(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("getFile timed out after 15s")), 15000)
      ),
    ]);
    console.log("[xdc] getFile succeeded, file_path:", file.file_path);

    const fileUrl = `${TELEGRAM_API_BASE}/file/bot${BOT_TOKEN}/${file.file_path}`;
    console.log("[xdc] fetching file from:", `${TELEGRAM_API_BASE}/file/bot<REDACTED>/${file.file_path}`);
        const controller = new AbortController();
    let idleTimer = setTimeout(
      () => controller.abort(new Error("Download stalled (no data for 15s)")),
      15000
    );
    const resetIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(
        () => controller.abort(new Error("Download stalled (no data for 15s)")),
        15000
      );
    };

    const expectedSize = file.file_size || doc.file_size || 0;
    const buffer = await downloadFileInChunks(fileUrl, expectedSize, doc.file_name);
    console.log("[xdc] buffer ready, bytes:", buffer.length, "creating AdmZip...");
    const zip = new AdmZip(buffer);
    console.log("[xdc] AdmZip created, entries:", zip.getEntries().length);

    let title = doc.file_name.replace(/\.xdc$/i, "");
    const manifestEntry = zip.getEntry("manifest.toml");
    if (manifestEntry) {
      try {
        const parsed = parseToml(manifestEntry.getData().toString("utf8"));
        if (parsed.name) title = String(parsed.name);
      } catch {
        // Fallback to filename
      }
    }

    const slug = `${slugify(title)}-${crypto.randomBytes(3).toString("hex")}`;
    const targetDir = path.join(GAMES_DIR, slug);

    // Prevent Zip-Slip path traversal before extracting
    for (const entry of zip.getEntries()) {
      const resolvedPath = path.resolve(targetDir, entry.entryName);
      if (
        resolvedPath !== targetDir &&
        !resolvedPath.startsWith(targetDir + path.sep)
      ) {
        throw new Error("Unsafe file path detected inside .xdc archive");
      }
    }

    console.log("[xdc] creating targetDir:", targetDir);
    fs.mkdirSync(targetDir, { recursive: true });
    console.log("[xdc] calling zip.extractAllTo...");
    zip.extractAllTo(targetDir, true);
    console.log("[xdc] zip.extractAllTo finished");

    const indexPath = path.join(targetDir, "index.html");
    if (!fs.existsSync(indexPath)) {
      throw new Error("Invalid .xdc archive: missing index.html");
    }

    console.log("[xdc] rewriting index.html...");
    let html = fs.readFileSync(indexPath, "utf8");

    html = html.replace(/\s+crossorigin(?:=["'][^"']*["'])?/gi, "");
    const hasRootRelative = /(href|src)=["']\/(?!\/|play\/|telegram-webxdc-shim\.js|webxdc\.js)/i.test(html);
    if (hasRootRelative) {
      html = html.replace(/(href|src)=["']\/(?!\/|play\/|telegram-webxdc-shim\.js|webxdc\.js)/gi, '$1="');
    }

    const baseTag = hasRootRelative ? `<base href="/play/${slug}/">` : "";
    const injection = `
      ${baseTag}
      <script src="https://telegram.org/js/telegram-web-app.js"></script>
      <script src="/telegram-webxdc-shim.js"></script>
    `;

    if (html.includes("<head>")) {
      html = html.replace("<head>", `<head>${injection}`);
    } else {
      html = `${injection}\n${html}`;
    }
    html = html.replace(
      /(data-src=["']|System\.import\(\s*["'])(?!\.\/|\/|https?:)/gi,
      "$1./"
    );
    fs.writeFileSync(indexPath, html, "utf8");
    console.log("[xdc] index.html written");

    const chatId = ctx.chat.id;
    const safeChatId = String(chatId).replace("-", "m");
    const sessionKey = `${safeChatId}__${slug}`;

    console.log("[xdc] inserting game and session into DB:", slug, sessionKey);
    await pool.query(
      `INSERT INTO games (slug, title) VALUES ($1, $2)`,
      [slug, title]
    );
    await pool.query(
      `INSERT INTO sessions (session_key, chat_id, game_slug) VALUES ($1, $2, $3)`,
      [sessionKey, chatId, slug]
    );

    console.log("[xdc] rendering card text...");
    const cardText = await renderCardText(title, sessionKey);
    console.log("[xdc] calling editMessageText...");
    const sentCard = await ctx.api.editMessageText(
      chatId,
      statusMsg.message_id,
      cardText,
      {
        parse_mode: "HTML",
        reply_markup: buildPlayKeyboard(sessionKey),
      }
    );

    await pool.query(
      `UPDATE sessions SET message_id = $1 WHERE session_key = $2`,
      [sentCard.message_id, sessionKey]
    );
    console.log("[xdc] completed successfully:", slug);
  } catch (err) {
    console.error("Error processing .xdc:", err);
    await ctx.api.editMessageText(
      ctx.chat.id,
      statusMsg.message_id,
      `❌ Failed to load .xdc game: ${err.message}`
    );
  }
});

// /leaderboard command for the current group
bot.command("leaderboard", async (ctx) => {
  const { rows } = await pool.query(
    `SELECT s.session_key, g.title
     FROM sessions s
     JOIN games g ON g.slug = s.game_slug
     WHERE s.chat_id = $1
     ORDER BY s.created_at ASC`,
    [ctx.chat.id]
  );

  if (rows.length === 0) {
    return ctx.reply("No games have been uploaded to this group yet.");
  }

  for (let i = 0; i < rows.length; i++) {
    const { session_key, title } = rows[i];
    const text = await renderCardText(title, session_key);
    await ctx.reply(text, {
      parse_mode: "HTML",
      reply_markup: buildPlayKeyboard(session_key),
    });

    // Small pause between cards to avoid Telegram group message rate limits
    if (i < rows.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
});

async function sendGameTemplatePicker(ctx) {
  const senderId = ctx.from?.id;
  if (!senderId || !ALLOWED_ADMINS.has(senderId)) {
    return ctx.reply("⛔ Only configured bot admins can launch games.");
  }

  const { rows } = await pool.query(
    `SELECT slug, title
     FROM games
     WHERE is_template = TRUE
     ORDER BY created_at DESC`
  );

  if (rows.length === 0) {
    return ctx.reply("No game templates on the server yet. Upload one in /admin.");
  }

  const kb = new InlineKeyboard();
  for (const g of rows) {
    kb.text(`🎮 ${g.title}`, `launch:${g.slug}`).row();
  }

  await ctx.reply("🕹 <b>Choose a game template to launch in this chat:</b>", {
    parse_mode: "HTML",
    reply_markup: kb,
  });
}

bot.command("games", sendGameTemplatePicker);

bot.on("message:text", async (ctx, next) => {
  const text = ctx.message.text || "";
  const mentionRegex = new RegExp(`@${CLEAN_BOT_USERNAME}\\b`, "i");
  if (mentionRegex.test(text)) {
    return sendGameTemplatePicker(ctx);
  }
  return next();
});

bot.callbackQuery(/^launch:([a-z0-9-]+)$/, async (ctx) => {
  const senderId = ctx.from?.id;
  if (!senderId || !ALLOWED_ADMINS.has(senderId)) {
    return ctx.answerCallbackQuery({
      text: "Only configured bot admins can launch games.",
      show_alert: true,
    }).catch(() => {});
  }

  const slug = ctx.match[1];
  const { rows } = await pool.query(
    `SELECT slug, title
     FROM games
     WHERE slug = $1 AND is_template = TRUE`,
    [slug]
  );

  if (rows.length === 0) {
    return ctx.answerCallbackQuery({ text: "Game template not found.", show_alert: true }).catch(() => {});
  }

  const { title } = rows[0];
  const chatId = ctx.chat.id;
  const safeChatId = String(chatId).replace("-", "m");
  const sessionKey = `${safeChatId}__${slug}__${crypto.randomBytes(2).toString("hex")}`;

  await pool.query(
    `INSERT INTO sessions (session_key, chat_id, game_slug) VALUES ($1, $2, $3)`,
    [sessionKey, chatId, slug]
  );

  const cardText = await renderCardText(title, sessionKey);
  await ctx.answerCallbackQuery({ text: `Launching ${title}...` }).catch(() => {});

  const edited = await ctx.editMessageText(cardText, {
    parse_mode: "HTML",
    reply_markup: buildPlayKeyboard(sessionKey),
  });

  if (edited && typeof edited === "object" && "message_id" in edited) {
    await pool.query(
      `UPDATE sessions SET message_id = $1 WHERE session_key = $2`,
      [edited.message_id, sessionKey]
    );
  }
});


// 2. Mini App Entrypoint
app.get("/", (req, res) => {
  const startParam = req.query.tgWebAppStartParam;
  if (typeof startParam === "string" && startParam.includes("__")) {
    const [, slug] = startParam.split("__");
    if (slug && /^[a-z0-9-]+$/.test(slug)) {
      res.cookie("webxdc_slug", slug, {
        path: "/",
        sameSite: "none",
        secure: true,
      });
      res.set("Cache-Control", "no-store");
      const targetUrl = `/play/${slug}/index.html?session=${encodeURIComponent(startParam)}`;
      const safeTarget = JSON.stringify(targetUrl).replace(/</g, "\\u003c");
      return res.type("html").send(`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<script>
(function () {
  var hash = window.location.hash || "";
  try {
    sessionStorage.setItem("__tg_root_hash", hash ? "1" : "0");
    if (hash) {
      var parts = hash.slice(1).split("&");
      for (var i = 0; i < parts.length; i++) {
        var eq = parts[i].indexOf("=");
        var k = eq === -1 ? parts[i] : parts[i].slice(0, eq);
        if (k === "tgWebAppData") {
          var v = eq === -1 ? "" : parts[i].slice(eq + 1);
          var raw = v;
          try { raw = decodeURIComponent(v); } catch (e) {}
          if (raw) sessionStorage.setItem("__tg_init_data", raw);
          break;
        }
      }
    }
  } catch (e) {}
  window.location.replace(${safeTarget} + hash);
})();
</script>
</head>
<body></body>
</html>`);
    }
  }
  res.send("Telegram webxdc Bridge is running.");
});


// 3. webxdc State Sync & Score API
app.get("/api/updates", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const diag = String(req.header("X-Tg-Diag") || "none").slice(0, 120);
  const tgUser = verifyInitData(
    req.header("X-Telegram-Init-Data"),
    `GET ${req.query.session || ""} diag=${diag}`
  );
  if (!tgUser) {
    return res.status(401).json({ error: "Invalid Telegram initData signature" });
  }

  const sessionKey = String(req.query.session || "");
  const since = Number(req.query.since || 0);

  const { rows } = await pool.query(
    `SELECT serial, payload, descr,
            (SELECT MAX(serial) FROM updates WHERE session_key = $1) AS max_serial
     FROM updates
     WHERE session_key = $1 AND serial > $2
     ORDER BY serial ASC`,
    [sessionKey, since]
  );

  res.json(
    rows.map((r) => ({
      serial: Number(r.serial),
      max_serial: Number(r.max_serial || r.serial),
      payload: r.payload,
      descr: r.descr,
    }))
  );
});

app.post("/api/updates", async (req, res) => {
  const sessionKey = String(req.query.session || "");
  const diag = String(req.header("X-Tg-Diag") || "none").slice(0, 120);
  const tgUser = verifyInitData(
    req.header("X-Telegram-Init-Data"),
    `POST ${sessionKey} diag=${diag}`
  );
  if (!tgUser) {
    return res.status(401).json({ error: "Invalid Telegram initData signature" });
  }

  const userId = tgUser.id;
  const userName = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(" ") || "Player";
  const { payload = {}, descr = "", score } = req.body || {};

  const sessionRes = await pool.query(
    `SELECT s.chat_id, s.message_id, g.title
     FROM sessions s
     JOIN games g ON g.slug = s.game_slug
     WHERE s.session_key = $1`,
    [sessionKey]
  );

  if (sessionRes.rows.length === 0) {
    return res.status(404).json({ error: "Game session not found" });
  }

  const session = sessionRes.rows[0];

  await pool.query(
    `INSERT INTO updates (session_key, sender_id, sender_name, payload, descr)
     VALUES ($1, $2, $3, $4, $5)`,
    [sessionKey, userId, userName, JSON.stringify(payload), descr]
  );

  if (typeof score === "number" && !Number.isNaN(score)) {
    const prevStatsRes = await pool.query(
      `SELECT
         (SELECT MAX(score) FROM scores WHERE session_key = $1) AS session_best,
         (SELECT score FROM scores WHERE session_key = $1 AND user_id = $2) AS personal_best,
         (SELECT COUNT(*)::int FROM scores WHERE session_key = $1) AS total_players,
         (
           SELECT 1 + COUNT(*)::int
           FROM scores
           WHERE session_key = $1
             AND score > COALESCE(
               (SELECT score FROM scores WHERE session_key = $1 AND user_id = $2),
               -1
             )
         ) AS old_rank`,
      [sessionKey, userId]
    );

    const row = prevStatsRes.rows[0];
    const prevSessionBest =
      row.session_best !== null ? Number(row.session_best) : null;
    const prevPersonalBest =
      row.personal_best !== null ? Number(row.personal_best) : null;
    const isNewPlayer = prevPersonalBest === null;

    const isNewSessionRecord =
      prevSessionBest === null || score > prevSessionBest;
    const isNewPersonalRecord =
      !isNewSessionRecord &&
      prevPersonalBest !== null &&
      score > prevPersonalBest;

    if (isNewPlayer || isNewSessionRecord || isNewPersonalRecord) {
      await pool.query(
        `INSERT INTO scores (session_key, user_id, user_name, score)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (session_key, user_id)
         DO UPDATE SET
           score = GREATEST(scores.score, EXCLUDED.score),
           user_name = EXCLUDED.user_name,
           updated_at = NOW()`,
        [sessionKey, userId, userName, score]
      );

      scheduleCardRefresh(
        session.chat_id,
        session.message_id,
        session.title,
        sessionKey
      );
    }

    if (isNewSessionRecord) {
      const safeUser = escapeHtml(userName);
      const safeTitle = escapeHtml(session.title);
      const announcement = `👑 <b>New Group Record!</b>\n<b>${safeUser}</b> just set the top score in <b>${safeTitle}</b>: <b>${score}</b>!`;
      sendAnnouncementWithRetry(session.chat_id, announcement, session.message_id);
    } else if (isNewPersonalRecord) {
      const pbMode = await getChatPbMode(session.chat_id);

      if (pbMode !== "off") {
        const postRankRes = await pool.query(
          `SELECT
             COUNT(*)::int AS total_players,
             (1 + COUNT(*) FILTER (WHERE score > $2))::int AS new_rank
           FROM scores
           WHERE session_key = $1`,
          [sessionKey, score]
        );

        const totalPlayers = postRankRes.rows[0].total_players;
        const newRank = postRankRes.rows[0].new_rank;
        const oldRank = row.old_rank;

        const quarterCutoff = Math.max(1, Math.ceil(totalPlayers / 4));
        const inFirstQuarter = newRank <= quarterCutoff;
        const rankImproved = newRank < oldRank;

        let shouldAnnounce = false;
        if (pbMode === "always") shouldAnnounce = true;
        else if (pbMode === "top_quarter") shouldAnnounce = inFirstQuarter;
        else if (pbMode === "rank_change") shouldAnnounce = rankImproved;
        else if (pbMode === "rank_and_quarter") {
          shouldAnnounce = rankImproved && inFirstQuarter;
        }

        if (shouldAnnounce) {
          const safeUser = escapeHtml(userName);
          const safeTitle = escapeHtml(session.title);
          const rankNote = rankImproved ? ` (Rank #${oldRank} → #${newRank})` : ` (Rank #${newRank})`;
          const announcement = `🔥 <b>New Personal Best!</b>\n<b>${safeUser}</b> beat their previous record (${prevPersonalBest}) in <b>${safeTitle}</b> with <b>${score}</b>${rankNote}!`;
          sendAnnouncementWithRetry(session.chat_id, announcement, session.message_id);
        }
      }
    }
  }

  res.json({ ok: true });
});

// 4. Admin Panel & Game Management API
function verifyAdminPassword(plainPassword) {
  if (typeof plainPassword !== "string") return false;
  const candidateHash = crypto
    .createHash("sha256")
    .update(plainPassword, "utf8")
    .digest("hex");
  const expectedBuf = Buffer.from(ADMIN_PASSWORD_HASH.trim().toLowerCase(), "utf8");
  const candidateBuf = Buffer.from(candidateHash, "utf8");
  if (expectedBuf.length !== candidateBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, candidateBuf);
}

function createAdminToken() {
  const exp = Date.now() + 12 * 60 * 60 * 1000; // 12 hours
  const sig = crypto
    .createHmac("sha256", BOT_TOKEN)
    .update(`admin:${exp}`)
    .digest("hex");
  return `${exp}.${sig}`;
}

function requireAdminAuth(req, res, next) {
  const auth = req.header("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const [expStr, sig] = token.split(".");
  const exp = Number(expStr);

  if (!exp || !sig || Date.now() > exp) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const expectedSig = crypto
    .createHmac("sha256", BOT_TOKEN)
    .update(`admin:${exp}`)
    .digest("hex");

  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  next();
}

app.get("/admin", (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "admin.html"));
});

app.post("/api/admin/login", (req, res) => {
  const { password } = req.body || {};
  if (!verifyAdminPassword(password)) {
    return res.status(401).json({ error: "Incorrect password" });
  }
  res.json({ token: createAdminToken() });
});

app.get("/api/admin/games", requireAdminAuth, async (req, res) => {
  const type = req.query.type;
  const whereClause =
    type === "template"
      ? "WHERE g.is_template = TRUE"
      : type === "instance"
        ? "WHERE g.is_template = FALSE"
        : "";

  const { rows } = await pool.query(`
    SELECT
      g.slug,
      g.title,
      g.is_template,
      g.created_at,
      COUNT(DISTINCT s.session_key)::int AS session_count,
      COUNT(DISTINCT sc.user_id)::int AS player_count
    FROM games g
    LEFT JOIN sessions s ON s.game_slug = g.slug
    LEFT JOIN scores sc ON sc.session_key = s.session_key
    ${whereClause}
    GROUP BY g.slug, g.title, g.is_template, g.created_at
    ORDER BY g.created_at DESC
  `);
  res.json(rows);
});

// Upload a new .xdc game template directly from /admin
app.post(
  "/api/admin/games",
  requireAdminAuth,
  express.raw({ type: "application/octet-stream", limit: "50mb" }),
  async (req, res) => {
    try {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ error: "Empty .xdc file" });
      }
      const fileName = decodeURIComponent(req.header("X-File-Name") || "game.xdc");
      const customTitle = decodeURIComponent(req.header("X-Game-Title") || "");

      const { slug, title } = unpackXdcBuffer(req.body, fileName, customTitle);
      await pool.query(
        `INSERT INTO games (slug, title, is_template) VALUES ($1, $2, TRUE)`,
        [slug, title]
      );

      res.json({ ok: true, slug, title });
    } catch (err) {
      console.error("Admin upload error:", err);
      res.status(400).json({ error: err.message || "Failed to unpack .xdc" });
    }
  }
);

// Rename an existing game template
app.patch("/api/admin/games/:slug", requireAdminAuth, async (req, res) => {
  const slug = String(req.params.slug || "");
  const title = String(req.body?.title || "").trim();
  if (!/^[a-z0-9-]+$/.test(slug) || !title) {
    return res.status(400).json({ error: "Valid slug and title are required" });
  }

  const upd = await pool.query(
    `UPDATE games SET title = $1 WHERE slug = $2 RETURNING slug, title`,
    [title, slug]
  );
  if (upd.rows.length === 0) {
    return res.status(404).json({ error: "Game not found" });
  }
  res.json({ ok: true, ...upd.rows[0] });
});

// Replace the .xdc file of an existing game template (keeps the same slug & sessions)
app.put(
  "/api/admin/games/:slug/file",
  requireAdminAuth,
  express.raw({ type: "application/octet-stream", limit: "50mb" }),
  async (req, res) => {
    try {
      const slug = String(req.params.slug || "");
      if (!/^[a-z0-9-]+$/.test(slug)) {
        return res.status(400).json({ error: "Invalid slug" });
      }
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ error: "Empty .xdc file" });
      }

      const existing = await pool.query(`SELECT title FROM games WHERE slug = $1`, [slug]);
      if (existing.rows.length === 0) {
        return res.status(404).json({ error: "Game not found" });
      }

      const fileName = decodeURIComponent(req.header("X-File-Name") || "game.xdc");
      const customTitle = decodeURIComponent(req.header("X-Game-Title") || "") || existing.rows[0].title;

      const { title } = unpackXdcBuffer(req.body, fileName, customTitle, slug);
      await pool.query(`UPDATE games SET title = $1 WHERE slug = $2`, [title, slug]);

      res.json({ ok: true, slug, title });
    } catch (err) {
      console.error("Admin replace error:", err);
      res.status(400).json({ error: err.message || "Failed to replace .xdc" });
    }
  }
);

app.delete("/api/admin/games/:slug", requireAdminAuth, async (req, res) => {
  const slug = String(req.params.slug || "");
  if (!/^[a-z0-9-]+$/.test(slug)) {
    return res.status(400).json({ error: "Invalid slug" });
  }

  const delRes = await pool.query(
    `DELETE FROM games WHERE slug = $1 RETURNING slug`,
    [slug]
  );

  if (delRes.rows.length === 0) {
    return res.status(404).json({ error: "Game not found" });
  }

  const targetDir = path.resolve(GAMES_DIR, slug);
  if (targetDir.startsWith(GAMES_DIR + path.sep)) {
    fs.rmSync(targetDir, { recursive: true, force: true });
  }

  res.json({ ok: true, deleted: slug });
});

async function start() {
  console.log("[start] initializing DB...");
  await initDb();
  console.log("[start] DB initialized");
  console.log(`Bot: @${CLEAN_BOT_USERNAME} | App: ${CLEAN_SHORT_NAME || "(main)"} | Admins: ${ALLOWED_ADMINS.size}`);
  app.listen(PORT, () => {
    console.log(`webxdc bridge listening on port ${PORT}`);
  });
  console.log("[start] calling bot.start()...");
  bot.start({
    drop_pending_updates: true,
  });
}

start();

const pendingCardUpdates = new Map();

function scheduleCardRefresh(chatId, messageId, title, sessionKey, delayMs = 1500) {
  if (!messageId) return;
  if (pendingCardUpdates.has(sessionKey)) {
    clearTimeout(pendingCardUpdates.get(sessionKey));
  }

  const timer = setTimeout(async () => {
    pendingCardUpdates.delete(sessionKey);
    try {
      const updatedText = await renderCardText(title, sessionKey);
      await bot.api.editMessageText(chatId, Number(messageId), updatedText, {
        parse_mode: "HTML",
        reply_markup: buildPlayKeyboard(sessionKey),
      });
    } catch (err) {
      const desc = String(err?.description || err?.message || err);
      if (desc.includes("message is not modified")) return;

      const retryMatch = desc.match(/retry after (\d+)/i);
      if (retryMatch) {
        const waitMs = (Number(retryMatch[1]) + 1) * 1000;
        scheduleCardRefresh(chatId, messageId, title, sessionKey, waitMs);
      } else {
        console.error(`Failed to edit leaderboard card (${sessionKey}):`, desc);
      }
    }
  }, delayMs);

  pendingCardUpdates.set(sessionKey, timer);
}

// List all recorded scores across sessions (for anti-cheat moderation)
app.get("/api/admin/scores", requireAdminAuth, async (_req, res) => {
  const { rows } = await pool.query(`
    SELECT
      sc.session_key,
      sc.user_id::text AS user_id,
      sc.user_name,
      sc.score,
      sc.updated_at,
      s.chat_id::text AS chat_id,
      s.message_id::text AS message_id,
      g.title AS game_title
    FROM scores sc
    JOIN sessions s ON s.session_key = sc.session_key
    JOIN games g ON g.slug = s.game_slug
    ORDER BY sc.updated_at DESC
    LIMIT 200
  `);
  res.json(rows);
});

// Delete a cheated score record and refresh the Telegram leaderboard card
app.delete("/api/admin/scores/:sessionKey/:userId", requireAdminAuth, async (req, res) => {
  const sessionKey = String(req.params.sessionKey || "");
  const userId = String(req.params.userId || "");

  if (!/^[a-z0-9_-]+$/i.test(sessionKey) || !/^\d+$/.test(userId)) {
    return res.status(400).json({ error: "Invalid sessionKey or userId" });
  }

  const sessionRes = await pool.query(
    `SELECT s.chat_id, s.message_id, g.title
     FROM sessions s
     JOIN games g ON g.slug = s.game_slug
     WHERE s.session_key = $1`,
    [sessionKey]
  );

  if (sessionRes.rows.length === 0) {
    return res.status(404).json({ error: "Session not found" });
  }

  const delRes = await pool.query(
    `DELETE FROM scores WHERE session_key = $1 AND user_id = $2 RETURNING user_name`,
    [sessionKey, userId]
  );

  if (delRes.rows.length === 0) {
    return res.status(404).json({ error: "Score record not found" });
  }

  // Also remove that user's updates in this session so the in-game scoreboard stays clean
  await pool.query(
    `DELETE FROM updates WHERE session_key = $1 AND sender_id = $2`,
    [sessionKey, userId]
  );

  const session = sessionRes.rows[0];
  let telegramUpdated = false;

  if (session.message_id) {
    try {
      const updatedText = await renderCardText(session.title, sessionKey);
      await bot.api.editMessageText(
        session.chat_id,
        Number(session.message_id),
        updatedText,
        {
          parse_mode: "HTML",
          reply_markup: buildPlayKeyboard(sessionKey),
        }
      );
      telegramUpdated = true;
    } catch (err) {
      const desc = String(err?.description || err?.message || err);
      if (!desc.includes("message is not modified")) {
        console.error("Failed to update Telegram card after score deletion:", desc);
      }
    }
  }

  res.json({
    ok: true,
    deletedUser: delRes.rows[0].user_name,
    telegramUpdated,
  });
});

// List known group chats from sessions
app.get("/api/admin/chats", requireAdminAuth, async (_req, res) => {
  const { rows } = await pool.query(`
    SELECT
      s.chat_id::text AS chat_id,
      COUNT(DISTINCT s.session_key)::int AS session_count,
      MAX(s.created_at) AS last_active
    FROM sessions s
    GROUP BY s.chat_id
    ORDER BY last_active DESC
  `);
  res.json(rows);
});

// Send a message through the bot to a group chat
app.get("/api/admin/messages", requireAdminAuth, async (req, res) => {
  const chatId = String(req.query.chatId || "").trim();
  const limit = Math.min(200, Math.max(1, Number(req.query.limit || 60)));
  if (!/^-?\d+$/.test(chatId)) {
    return res.status(400).json({ error: "Valid numeric chatId is required" });
  }
  const { rows } = await pool.query(
    `SELECT message_id::text, sender_id::text, sender_name, sender_username,
            text, reply_to_message_id::text, created_at
     FROM chat_messages
     WHERE chat_id = $1
     ORDER BY message_id DESC
     LIMIT $2`,
    [chatId, limit]
  );
  res.json(rows.reverse());
});

app.post("/api/admin/message", requireAdminAuth, async (req, res) => {
  const chatId = String(req.body?.chatId || "").trim();
  const text = String(req.body?.text || "").trim();
  const replyToMessageId = req.body?.replyToMessageId
    ? Number(req.body.replyToMessageId)
    : null;

  if (!/^-?\d+$/.test(chatId)) {
    return res.status(400).json({ error: "Valid numeric chatId is required" });
  }
  if (!text) {
    return res.status(400).json({ error: "Message text cannot be empty" });
  }

  try {
    const sent = await bot.api.sendMessage(chatId, text, {
      parse_mode: "HTML",
      ...(replyToMessageId
        ? { reply_parameters: { message_id: replyToMessageId } }
        : {}),
    });
    res.json({ ok: true, messageId: sent.message_id });
  } catch (err) {
    const desc = String(err?.description || err?.message || err);
    res.status(502).json({ error: `Telegram API error: ${desc}` });
  }
});


app.get("/api/admin/chats", requireAdminAuth, async (_req, res) => {
  const { rows } = await pool.query(`
    SELECT
      s.chat_id::text AS chat_id,
      COALESCE(cs.pb_mode, 'always') AS pb_mode,
      COUNT(DISTINCT s.session_key)::int AS session_count,
      MAX(s.created_at) AS last_active
    FROM sessions s
    LEFT JOIN chat_settings cs ON cs.chat_id = s.chat_id
    GROUP BY s.chat_id, cs.pb_mode
    ORDER BY last_active DESC
  `);
  res.json(rows);
});

app.post("/api/admin/chats/:chatId/pbmode", requireAdminAuth, async (req, res) => {
  const chatId = String(req.params.chatId || "").trim();
  const mode = String(req.body?.mode || "").trim();
  if (!/^-?\d+$/.test(chatId) || !PB_MODES[mode]) {
    return res.status(400).json({ error: "Invalid chatId or mode" });
  }
  await setChatPbMode(chatId, mode);
  res.json({ ok: true, chatId, mode });
});


