import crypto from "node:crypto";
import dns from "node:dns";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import express from "express";
import { Bot, InlineKeyboard, webhookCallback } from "grammy";
import { parse as parseToml } from "smol-toml";
import { initDb, pool } from "./db.js";

dns.setDefaultResultOrder("ipv4first");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GAMES_DIR = path.resolve(__dirname, "../games");
const PUBLIC_DIR = path.resolve(__dirname, "../public");

const {
  BOT_TOKEN,
  BOT_USERNAME,
  MINI_APP_SHORT_NAME = "play",
  TELEGRAM_PROXY_URL = "https://api.telegram.org",
  PUBLIC_URL = "",
  ADMIN_IDS = "",
  ADMIN_PASSWORD_HASH,
  PORT = 3000,
} = process.env;

if (!BOT_TOKEN || !BOT_USERNAME || !ADMIN_PASSWORD_HASH) {
  throw new Error("BOT_TOKEN, BOT_USERNAME, and ADMIN_PASSWORD_HASH must be set in .env");
}

const CLEAN_PUBLIC_URL = PUBLIC_URL.replace(/\/+$/, "").trim();
const CLEAN_BOT_USERNAME = BOT_USERNAME.replace(/^@+/, "").trim();
const CLEAN_SHORT_NAME = MINI_APP_SHORT_NAME.replace(/^\/+|\/+$/g, "").trim();
const TELEGRAM_API_BASE = TELEGRAM_PROXY_URL.replace(/\/+$/, "");

const ALLOWED_ADMINS = new Set(
  ADMIN_IDS.split(",")
    .map((id) => Number(id.trim()))
    .filter((id) => Number.isInteger(id) && id > 0)
);

const bot = new Bot(BOT_TOKEN, {
  client: {
    apiRoot: TELEGRAM_API_BASE,
    timeoutSeconds: 30,
    fetch: (url, init = {}) => {
      const headers = new Headers(init.headers || {});
      headers.set("Connection", "close");
      return fetch(url, {
        ...init,
        headers,
        signal: init.signal || AbortSignal.timeout(30000),
      });
    },
  },
});

bot.api.config.use(async (prev, method, payload, signal) => {
  if (method === "getUpdates") {
    return prev(method, payload, signal);
  }
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await prev(method, payload, signal);
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || err);
      const isTransient =
        msg.includes("Network request") ||
        msg.includes("fetch failed") ||
        msg.includes("ECONNRESET") ||
        msg.includes("ETIMEDOUT") ||
        msg.includes("UND_ERR") ||
        msg.includes("TimeoutError");
      if (!isTransient || attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, attempt * 800));
    }
  }
  throw lastErr;
});

bot.catch((err) => {
  const inner = err.error || err;
  const cause = inner?.cause || inner?.error?.cause || "";
  console.error(
    `grammY error on update ${err.ctx?.update?.update_id}:`,
    inner?.description || inner?.message || inner,
    cause ? `| cause: ${cause.code || ""} ${cause.address || ""}:${cause.port || ""} ${cause.message || cause}` : ""
  );
});

const app = express();

const WEBHOOK_PATH = "/api/telegram-webhook";
const WEBHOOK_SECRET = crypto
  .createHash("sha256")
  .update(`webhook:${BOT_TOKEN}`)
  .digest("hex")
  .slice(0, 32);

if (CLEAN_PUBLIC_URL) {
  app.post(
    WEBHOOK_PATH,
    express.json({ limit: "2mb" }),
    (req, res, next) => {
      if (!req.body || typeof req.body !== "object" || typeof req.body.update_id !== "number") {
        return res.status(200).json({ ok: true });
      }
      next();
    },
    webhookCallback(bot, "express", "return", 30000, WEBHOOK_SECRET)
  );
}

app.use(express.json({ limit: "2mb" }));
app.use(express.static(PUBLIC_DIR));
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

function verifyInitData(initData) {
  if (!initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;

  params.delete("hash");
  const dataCheckString = Array.from(params.entries())
    .sort(([a], [b]) => a.localeCompare(b))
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

  if (computedHash !== hash) return null;

  const userJson = params.get("user");
  return userJson ? JSON.parse(userJson) : null;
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
    return ctx.answerCallbackQuery({ text: "Invalid option.", show_alert: true }).catch(() => {});
  }
  if (!(await canConfigureGroup(ctx))) {
    return ctx.answerCallbackQuery({
      text: "Only the group owner or admins can change this setting.",
      show_alert: true,
    }).catch(() => {});
  }

  await setChatPbMode(ctx.chat.id, mode);
  await ctx.answerCallbackQuery({ text: `Set to: ${PB_MODES[mode].short}` }).catch(() => {});
  await ctx
    .editMessageText(
      `⚙️ <b>Personal Best Announcement Mode</b>\nCurrent: <b>${PB_MODES[mode].label}</b>\n\nChoose when 🔥 Personal Best messages should be sent in this group:`,
      {
        parse_mode: "HTML",
        reply_markup: buildPbModeKeyboard(mode),
      }
    )
    .catch(() => {});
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
async function fetchWithRetry(url, attempts = 3, timeoutMs = 30000) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url, {
        headers: { Connection: "close" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (err) {
      lastErr = err;
      if (i === attempts) break;
      await new Promise((r) => setTimeout(r, i * 1000));
    }
  }
  throw lastErr;
}

async function readArrayBufferWithTimeout(response, timeoutMs = 30000) {
  const timer = setTimeout(() => {
    response.body?.cancel?.().catch(() => {});
  }, timeoutMs);
  try {
    return await response.arrayBuffer();
  } finally {
    clearTimeout(timer);
  }
}

bot.on("message:document", async (ctx) => {
  const doc = ctx.message.document;
  if (!doc.file_name || !doc.file_name.toLowerCase().endsWith(".xdc")) return;

  const senderId = ctx.from?.id;
  if (!senderId || !ALLOWED_ADMINS.has(senderId)) {
    return ctx.reply("⛔ Only configured bot admins can upload new .xdc games.");
  }

  const statusMsg = await ctx.reply("⏳ Unpacking Delta Chat game (.xdc)...");

  try {
    console.log(`[xdc] start ${doc.file_name} (${doc.file_size || "?"} bytes) in chat ${ctx.chat.id}`);
    const file = await ctx.getFile();
    console.log(`[xdc] got file_path: ${file.file_path}`);

    const fileUrl = `${TELEGRAM_API_BASE}/file/bot${BOT_TOKEN}/${file.file_path}`;
    const response = await fetchWithRetry(fileUrl, 3, 30000);
    console.log(`[xdc] response headers ok, reading body...`);

    const arrayBuf = await readArrayBufferWithTimeout(response, 30000);
    const buffer = Buffer.from(arrayBuf);
    console.log(`[xdc] buffered ${buffer.length} bytes, unzipping...`);

    const zip = new AdmZip(buffer);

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

    for (const entry of zip.getEntries()) {
      const resolvedPath = path.resolve(targetDir, entry.entryName);
      if (
        resolvedPath !== targetDir &&
        !resolvedPath.startsWith(targetDir + path.sep)
      ) {
        throw new Error("Unsafe file path detected inside .xdc archive");
      }
    }

    fs.mkdirSync(targetDir, { recursive: true });
    zip.extractAllTo(targetDir, true);
    console.log(`[xdc] extracted to ${slug}, writing index.html...`);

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

    const chatId = ctx.chat.id;
    const safeChatId = String(chatId).replace("-", "m");
    const sessionKey = `${safeChatId}__${slug}`;

    await pool.query(
      `INSERT INTO games (slug, title) VALUES ($1, $2)`,
      [slug, title]
    );
    await pool.query(
      `INSERT INTO sessions (session_key, chat_id, game_slug) VALUES ($1, $2, $3)`,
      [sessionKey, chatId, slug]
    );

    console.log(`[xdc] extracted ${slug}, updating card...`);
    const cardText = await renderCardText(title, sessionKey);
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
  } catch (err) {
    console.error("Error processing .xdc:", err);
    await ctx.api.editMessageText(
      ctx.chat.id,
      statusMsg.message_id,
      `❌ Failed to load .xdc game: ${err.message}`
    );
  }
});

// /leaderboard command for all games in the current group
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

    if (i < rows.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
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
      return res.redirect(
        `/play/${slug}/index.html?session=${encodeURIComponent(startParam)}`
      );
    }
  }
  res.send("Telegram webxdc Bridge is running.");
});

// 3. webxdc State Sync & Score API
app.get("/api/updates", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const tgUser = verifyInitData(req.header("X-Telegram-Init-Data"));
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
  const tgUser = verifyInitData(req.header("X-Telegram-Init-Data"));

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
  const exp = Date.now() + 12 * 60 * 60 * 1000;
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

app.get("/api/admin/games", requireAdminAuth, async (_req, res) => {
  const { rows } = await pool.query(`
    SELECT
      g.slug,
      g.title,
      g.created_at,
      COUNT(DISTINCT s.session_key)::int AS session_count,
      COUNT(DISTINCT sc.user_id)::int AS player_count
    FROM games g
    LEFT JOIN sessions s ON s.game_slug = g.slug
    LEFT JOIN scores sc ON sc.session_key = s.session_key
    GROUP BY g.slug, g.title, g.created_at
    ORDER BY g.created_at DESC
  `);
  res.json(rows);
});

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

app.post("/api/admin/message", requireAdminAuth, async (req, res) => {
  const chatId = String(req.body?.chatId || "").trim();
  const text = String(req.body?.text || "").trim();

  if (!/^-?\d+$/.test(chatId)) {
    return res.status(400).json({ error: "Valid numeric chatId is required" });
  }
  if (!text) {
    return res.status(400).json({ error: "Message text cannot be empty" });
  }

  try {
    const sent = await bot.api.sendMessage(chatId, text, {
      parse_mode: "HTML",
    });
    res.json({ ok: true, messageId: sent.message_id });
  } catch (err) {
    const desc = String(err?.description || err?.message || err);
    res.status(502).json({ error: `Telegram API error: ${desc}` });
  }
});

async function start() {
  await initDb();
  console.log(
    `Bot: @${CLEAN_BOT_USERNAME} | App: ${CLEAN_SHORT_NAME || "(main)"} | Admins: ${ALLOWED_ADMINS.size}`
  );
  app.listen(PORT, () => {
    console.log(`webxdc bridge listening on port ${PORT}`);
  });

  if (CLEAN_PUBLIC_URL) {
    const webhookUrl = `${CLEAN_PUBLIC_URL}${WEBHOOK_PATH}`;
    await bot.api.setWebhook(webhookUrl, {
      secret_token: WEBHOOK_SECRET,
      drop_pending_updates: true,
    });
    console.log(`Webhook active: ${webhookUrl}`);
  } else {
    await bot.api.deleteWebhook({ drop_pending_updates: true }).catch(() => {});
    bot.start();
    console.log("Polling mode active (PUBLIC_URL not set)");
  }
}

start();
