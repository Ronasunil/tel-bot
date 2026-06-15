# tel-bot

A Telegram bot (Node.js) that answers **construction-material rate questions** from an Excel
sheet (`Rates new.xlsx`) using **OpenAI**. Ask things like *"cement rate in Edappally?"* and it
replies using the rates in the spreadsheet.

Uses long-polling, so it needs **no inbound ports / webhook / HTTPS** — only outbound internet.

## How it works

- On startup it reads the first sheet of `Rates new.xlsx` into memory and embeds the whole table
  in the prompt (the dataset is small, so no database is needed).
- Each message is sent to OpenAI (default `gpt-4o-mini`) with the rates table as context; the bot
  answers **only** from the table and politely declines unrelated questions.
- It keeps a short conversation memory **per chat** so follow-ups work (e.g. *"and the steel rate
  there?"*). Memory is persisted to a local `conversations.json` so it survives restarts.

## Setup

```bash
npm install
cp .env.example .env      # then edit .env: paste your BOT_TOKEN and OPENAI_API_KEY
```

### Environment variables

| Variable          | Required | Default             | Description                                   |
| ----------------- | -------- | ------------------- | --------------------------------------------- |
| `BOT_TOKEN`       | yes      | —                   | Telegram token from @BotFather                |
| `OPENAI_API_KEY`  | yes      | —                   | OpenAI API key                                |
| `OPENAI_MODEL`    | no       | `gpt-4o-mini`       | OpenAI chat model                             |
| `RATES_FILE`      | no       | `Rates new.xlsx`    | Path to the rates spreadsheet                 |
| `HISTORY_FILE`    | no       | `conversations.json`| Where per-chat conversation memory is stored  |

## Run locally

```bash
npm start
```

Open Telegram and message your bot.

### Commands

- `/start` (or `/help`) — show what the bot does + example questions
- `/reset` — clear the conversation memory for that chat

## Updating the rates

Replace `Rates new.xlsx` with a new file (same column layout), then restart the bot
(`npm run pm2:restart`) so it reloads the sheet.

## Run on EC2 24/7 (pm2 — local, no global install)

pm2 is a **local devDependency** here, so you do **not** need `sudo npm install -g pm2`.
`npm install` installs it into `node_modules`, and you call it directly.

```bash
# install Node 20 first (see project chat), then:
npm install                 # installs the bot deps + local pm2
cp .env.example .env        # paste real token

# call the local pm2 binary directly (any one of these works):
npx pm2 start bot.js --name hello-bot
# or: ./node_modules/.bin/pm2 start bot.js --name hello-bot
# or: npm run pm2:start

npx pm2 save
npx pm2 startup             # run the command it prints, then `npx pm2 save` again
```

> `npx pm2 startup` may still print a `sudo ...` line — that one `sudo` is only to register
> the systemd boot hook (so the bot survives a server reboot). pm2 itself stays local.
> If you skip `startup`, the bot still runs 24/7; it just won't auto-start after a reboot.

Useful (shortcuts defined in package.json):

```bash
npm run pm2:logs           # or: npx pm2 logs hello-bot
npm run pm2:restart
npm run pm2:stop
npx pm2 list
```

## Notes

- Only **one** process may poll a token at a time. A `409 Conflict` in the logs means the bot is running twice — kill the duplicate.
- `401 Unauthorized` means the token is wrong.
- Edit `bot.js` to change behavior, then `npm run pm2:restart`.
