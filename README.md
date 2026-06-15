# tel-bot

A minimal Telegram bot (Node.js) that replies **"hello"** to any message.
Uses long-polling, so it needs **no inbound ports / webhook / HTTPS** — only outbound internet.

## Setup

```bash
npm install
cp .env.example .env      # then edit .env and paste your real BOT_TOKEN
```

## Run locally

```bash
npm start
```

Open Telegram, message your bot → it replies `hello`.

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
- The bot replies "hello" to *everything*. Edit `bot.js` to change behavior, then `pm2 restart hello-bot`.
