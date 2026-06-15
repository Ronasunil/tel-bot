// Load env vars (BOT_TOKEN, OPENAI_API_KEY, ...) from a local .env file if present
// (no-op in prod if you use real env vars).
require('dotenv').config();

const fs = require('fs');
const TelegramBot = require('node-telegram-bot-api');
const OpenAI = require('openai');
const XLSX = require('xlsx');

// ---- Config & secrets -------------------------------------------------------
const token = process.env.BOT_TOKEN;
if (!token) {
  console.error('BOT_TOKEN is not set. Add it to a .env file or export it before running.');
  process.exit(1);
}

const openaiKey = process.env.OPENAI_API_KEY;
if (!openaiKey) {
  console.error('OPENAI_API_KEY is not set. Add it to a .env file or export it before running.');
  process.exit(1);
}

const MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';
const RATES_FILE = process.env.RATES_FILE || 'Rates new.xlsx';
const HISTORY_FILE = process.env.HISTORY_FILE || 'conversations.json';
const MAX_HISTORY = 8; // keep the last N messages (user + assistant) per chat
const MAX_INPUT_CHARS = 500; // reject longer messages before paying for a completion
const RATE_LIMIT_MAX = 5; // max messages per chat ...
const RATE_LIMIT_WINDOW_MS = 15000; // ... within this rolling window
const TELEGRAM_MAX_CHARS = 4096; // Telegram's hard limit per message

// ---- Load the rates spreadsheet once at startup -----------------------------
// The dataset is small, so we read the whole sheet into a CSV string and embed
// it in the prompt — no database / vector search needed.

// The "Month" column uses merged cells (one merge per month), so the value only
// lives on the first row of each block. Copy each merged cell's value into every
// row it spans, otherwise most rows ship to the LLM with a blank Month and it
// can't tell which month a rate belongs to.
function expandMergedCells(ws) {
  for (const m of ws['!merges'] || []) {
    const src = ws[XLSX.utils.encode_cell({ r: m.s.r, c: m.s.c })];
    if (!src) continue;
    for (let r = m.s.r; r <= m.e.r; r++) {
      for (let c = m.s.c; c <= m.e.c; c++) {
        ws[XLSX.utils.encode_cell({ r, c })] = { t: src.t, v: src.v, w: src.w };
      }
    }
  }
}

let ratesCsv;
try {
  const wb = XLSX.readFile(RATES_FILE);
  const ws = wb.Sheets[wb.SheetNames[0]];
  expandMergedCells(ws);
  ratesCsv = XLSX.utils.sheet_to_csv(ws).trim();
  if (!ratesCsv) throw new Error('the sheet appears to be empty');
  console.log(`Loaded rates from "${RATES_FILE}" (sheet "${wb.SheetNames[0]}").`);
} catch (err) {
  console.error(`Failed to read rates file "${RATES_FILE}": ${err.message}`);
  process.exit(1);
}

// ---- System prompt (rates-focused) ------------------------------------------
const SYSTEM_PROMPT = `You are a helpful assistant for a construction-materials "Rates Report".
Answer questions about material rates (cement, steel, sand, metal/aggregate, blocks, rubble, red earth) for the listed locations and months, using ONLY the table below.

Rules:
- Use ONLY the data in the table. Never invent or estimate values that are not present.
- If a requested location, month, brand, or material is not in the table, say so clearly.
- When you give a rate, mention the relevant Month and Location so the answer is unambiguous.
- If asked something unrelated to these construction-material rates, politely say you can only help with the rates report.
- Reply in the same language the user wrote in (English or Malayalam).
- Keep answers short and clear. Report numbers exactly as shown in the table.

Rates table (CSV; the first row is the header):
${ratesCsv}`;

// ---- Per-chat conversation memory (persisted to a local JSON file) ----------
const history = new Map(); // chatId (string) -> [{ role, content }, ...]

function loadHistory() {
  try {
    if (!fs.existsSync(HISTORY_FILE)) return;
    const obj = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
    for (const [chatId, msgs] of Object.entries(obj)) {
      if (Array.isArray(msgs)) history.set(chatId, msgs);
    }
    console.log(`Loaded history for ${history.size} chat(s) from "${HISTORY_FILE}".`);
  } catch (err) {
    // A missing/corrupt file is not fatal — just start with empty memory.
    console.warn(`Could not read history file "${HISTORY_FILE}" (starting empty): ${err.message}`);
  }
}

function saveHistory() {
  try {
    const tmp = `${HISTORY_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(history)));
    fs.renameSync(tmp, HISTORY_FILE); // atomic-ish replace
  } catch (err) {
    console.error(`Failed to save history to "${HISTORY_FILE}": ${err.message}`);
  }
}

loadHistory();

// ---- Rate limiting (per chat, rolling window) -------------------------------
const rateHits = new Map(); // chatId (string) -> [timestamp, ...]

function isRateLimited(key) {
  const now = Date.now();
  const recent = (rateHits.get(key) || []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  recent.push(now);
  rateHits.set(key, recent);
  return recent.length > RATE_LIMIT_MAX;
}

// Telegram rejects messages over 4096 chars, so split long replies and send in order.
async function sendLong(chatId, text) {
  for (let i = 0; i < text.length; i += TELEGRAM_MAX_CHARS) {
    await bot.sendMessage(chatId, text.slice(i, i + TELEGRAM_MAX_CHARS));
  }
}

// ---- Clients ----------------------------------------------------------------
const openai = new OpenAI({ apiKey: openaiKey });

// { polling: true } => the bot pulls updates from Telegram.
// No inbound ports / webhook / HTTPS needed — only outbound internet.
const bot = new TelegramBot(token, { polling: true });

const HELP_TEXT =
  'Hi! I answer questions about construction-material rates (cement, steel, sand, metal, blocks, rubble, red earth) for the locations and months in the rates report.\n\n' +
  'Examples:\n' +
  '• What is the cement rate in Edappally?\n' +
  '• Steel rate in Kottayam in May?\n' +
  '• Which location has the cheapest M sand?\n\n' +
  'Commands:\n' +
  '/reset — clear our conversation memory';

// ---- Message handling -------------------------------------------------------
bot.on('message', async (msg) => {
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();

  // Ignore non-text messages (photos, stickers, etc.)
  if (!text) return;

  // Commands
  if (text === '/start' || text === '/help') {
    bot.sendMessage(chatId, HELP_TEXT).catch((e) => console.error('send failed:', e.message));
    return;
  }
  if (text === '/reset') {
    history.delete(String(chatId));
    saveHistory();
    bot.sendMessage(chatId, 'Done — I cleared our conversation memory.')
      .catch((e) => console.error('send failed:', e.message));
    return;
  }

  const key = String(chatId);

  // Reject overlong input before paying for a completion.
  if (text.length > MAX_INPUT_CHARS) {
    bot.sendMessage(chatId, `Please keep your question under ${MAX_INPUT_CHARS} characters.`)
      .catch((e) => console.error('send failed:', e.message));
    return;
  }

  // Throttle per chat to protect against spam / runaway OpenAI cost.
  if (isRateLimited(key)) {
    bot.sendMessage(chatId, "You're sending messages too fast — please wait a moment and try again.")
      .catch((e) => console.error('send failed:', e.message));
    return;
  }

  const past = history.get(key) || [];

  try {
    bot.sendChatAction(chatId, 'typing').catch(() => {});

    const completion = await openai.chat.completions.create({
      model: MODEL,
      temperature: 0.2,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        ...past,
        { role: 'user', content: text },
      ],
    });

    const answer =
      completion.choices?.[0]?.message?.content?.trim() ||
      "Sorry, I couldn't find an answer for that.";

    await sendLong(chatId, answer);

    // Update + persist memory, keeping only the last MAX_HISTORY messages.
    const updated = [
      ...past,
      { role: 'user', content: text },
      { role: 'assistant', content: answer },
    ];
    history.set(key, updated.slice(-MAX_HISTORY));
    saveHistory();
  } catch (err) {
    console.error('OpenAI/send error:', err.message);
    bot.sendMessage(chatId, "Sorry, I couldn't process that right now. Please try again in a moment.")
      .catch((e) => console.error('send failed:', e.message));
  }
});

// Surface polling errors (e.g. 409 Conflict = bot running in two places, 401 = bad token)
bot.on('polling_error', (err) => {
  console.error('Polling error:', err.message);
});

// Keep the bot alive on unexpected errors. A stray rejection just gets logged;
// a truly uncaught exception logs and exits so a supervisor (pm2) can restart it.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
  process.exit(1);
});

console.log(`Bot is running... (model: ${MODEL})`);
