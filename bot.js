// Load BOT_TOKEN from a local .env file if present (no-op in prod if you use real env vars)
require('dotenv').config();

const TelegramBot = require('node-telegram-bot-api');

const token = process.env.BOT_TOKEN;
if (!token) {
  console.error('BOT_TOKEN is not set. Add it to a .env file or export it before running.');
  process.exit(1);
}

// { polling: true } => the bot pulls updates from Telegram.
// No inbound ports / webhook / HTTPS needed — only outbound internet.
const bot = new TelegramBot(token, { polling: true });

// Reply "hello" to ANY message the bot receives.
bot.on('message', (msg) => {
  bot.sendMessage(msg.chat.id, 'hello').catch((err) => {
    console.error('Failed to send message:', err.message);
  });
});

// Surface polling errors (e.g. 409 Conflict = bot running in two places, 401 = bad token)
bot.on('polling_error', (err) => {
  console.error('Polling error:', err.message);
});

console.log('Bot is running...');
