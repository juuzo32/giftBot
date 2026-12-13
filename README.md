# Couple's Telegram Gift-List Bot

A private, 2-user Telegram gift-list bot built with **TypeScript + grammY** and hosted on **Cloudflare Workers + Cloudflare D1** ($0/month Free Tier, no credit card required). Currently live with **Phase 1**, transitioning next to a **Mini-App-First** architecture (**Preact + Vite** hosted on Cloudflare Workers Static Assets).

## Key Features (Phase 1 — Live)

- **Shared Group Wishlist**: Auto-prompts to save links, photos/albums, forwarded items, and `#gift` messages in your couple's private group, or add items directly with `/add`.
- **Zero-Clutter Group Cleanup**: Single-window panels with `[✖️ Close]`, automatic deletion of user commands and `ForceReply` edit prompts/replies, `🎉`/`👍` emoji reactions, and auto-sweeping of expired capture prompts.
- **Priority & Price Sorting**: Sort by priority (`P1`–`P4`), newest, or price, and filter by partner or shared couple gifts via inline buttons (`/list`).
- **Spoiler-Free Secret Claiming (DM-Only)**: Claim gifts, mark them purchased, add private buyer notes, or mark them given in private DM (`/shop`, `/claimed`). Claims are never shown in group views, and a partner can never view or claim items on their own wishlist.
- **Fail-Closed Security**: Constant-time `X-Telegram-Bot-Api-Secret-Token` webhook verification, strict 2-user + 1-group allowlist, automatic leaving of unauthorized groups, and group-chat spoiler guardrails for `/shop`, `/claimed`, and `/secret`.

## Planned Direction: Mini-App-First (Next)

- **Chat = Capture Inbox + `/app` Launcher**: Send a gift name, URL, photo/album, forward, or `/add` in chat (the bot saves it, deletes its prompt, and reacts `🎉`). `/list`, `/shop`, and `/claimed` are removed in favor of a single `/app` button in the group (plus `/start` for onboarding) and the persistent DM Menu Button.
- **Mini App (Preact + Vite on Workers Static Assets) = All Main Features**: Visual 2-column gallery with Telegram photo thumbnails, priority/budget/tag/search/sort filters, an in-app `+ Add Gift` modal, detail bottom sheet with 1-tap priority/edit/delete, server-enforced DM Secret Shop & Claimed tracker, Secret Surprise Ideas, Key Dates & reminders, Partner Prefs/Sizing, Gifted History, Random Picker, and Settings.
- **Security & Cost**: Same $0/month Worker + D1, cryptographic HMAC-SHA256 `initData` authentication, server-side `chat_type` spoiler isolation, and signed `/api/media/:id` photo proxy (zero R2/blob storage).

## Prerequisites

- **Node.js 24+** (uses built-in `fetch`, `node:test`, `node:sqlite`, and native TypeScript test execution)
- A **Telegram account** and a private group with both partners
- A free **Cloudflare account** (Workers Free + D1 Free require no credit card)

---

## 1. BotFather & Telegram Group Setup

1. Open [@BotFather](https://t.me/BotFather) and run `/newbot`. Copy the `TELEGRAM_BOT_TOKEN`.
2. **Disable Group Privacy Mode** (required for auto-prompting links/photos/`#gift` in your group):
   - In `@BotFather`, run `/setprivacy` → select your bot → choose **Disable**.
3. Add the bot to your couple's private Telegram group.
4. *(Recommended)* Make the bot a **Group Admin** with **Delete Messages** (`can_delete_messages`) permission so if either partner accidentally types `/shop`, `/claimed`, or `/secret` in the group, the bot immediately deletes the command message to prevent spoilers.
5. Note your **Group Chat ID** (`ALLOWED_GROUP_ID`, negative integer like `-1001234567890`) and both **User IDs** (`ALLOWED_USER_IDS`, two comma-separated positive integers like `111111111,222222222`).
   - Before registering a webhook, you can send a message in the group and inspect `https://api.telegram.org/bot<TOKEN>/getUpdates` to read `message.chat.id` and each partner's `message.from.id`.

---

## 2. Create the Cloudflare D1 Database

Install dependencies and authenticate Wrangler:

```bash
npm install
npx wrangler login
```

Create the D1 database:

```bash
npx wrangler d1 create giftbot
```

Copy the returned `database_id` and replace `REPLACE_WITH_D1_DATABASE_ID` in [`wrangler.jsonc`](wrangler.jsonc):

```jsonc
"d1_databases": [
  {
    "binding": "DB",
    "database_name": "giftbot",
    "database_id": "<your-real-d1-database-id>",
    "migrations_dir": "migrations"
  }
]
```

*(Optional)* Adjust `DEFAULT_CURRENCY` (default `MDL`) and `DEFAULT_TIMEZONE` (default `Europe/Chisinau`) under `vars` in [`wrangler.jsonc`](wrangler.jsonc).

---

## 3. Run Database Migrations

Apply [`migrations/0001_initial.sql`](migrations/0001_initial.sql) to your remote D1 database (and local D1 if developing locally):

```bash
npm run db:migrate:remote
npm run db:migrate:local
```

---

## 4. Configure Secrets & Deploy

Generate a random 32+ character webhook secret containing only `A-Z`, `a-z`, `0-9`, `_`, or `-` (for example with Node):

```bash
node -e "console.log(crypto.randomBytes(32).toString('base64url'))"
```

Deploy the Worker once to obtain your `workers.dev` URL (`https://giftbot.<your-subdomain>.workers.dev`):

```bash
npm run deploy
```

Register the Telegram webhook, command menus, and print your compact `BOT_INFO_JSON`:

**PowerShell:**
```powershell
$env:TELEGRAM_BOT_TOKEN="123456789:YOUR_BOT_TOKEN"
$env:WEBHOOK_URL="https://giftbot.<your-subdomain>.workers.dev/webhook"
$env:WEBHOOK_SECRET_TOKEN="YOUR_GENERATED_SECRET"
npm run webhook:setup
```

**Bash / Zsh:**
```bash
TELEGRAM_BOT_TOKEN="123456789:YOUR_BOT_TOKEN" \
WEBHOOK_URL="https://giftbot.<your-subdomain>.workers.dev/webhook" \
WEBHOOK_SECRET_TOKEN="YOUR_GENERATED_SECRET" \
npm run webhook:setup
```

Upload all required Worker secrets (paste the compact `BOT_INFO_JSON` printed by `webhook:setup` when prompted):

```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put WEBHOOK_SECRET_TOKEN
npx wrangler secret put ALLOWED_GROUP_ID
npx wrangler secret put ALLOWED_USER_IDS
npx wrangler secret put BOT_INFO_JSON
```

Verify the Worker health endpoint:

```bash
curl https://giftbot.<your-subdomain>.workers.dev/health
# {"ok":true}
```

Then both partners should open a private DM with the bot and send `/start` so the bot records each partner's `dm_chat_id`.

> **Supergroup migration note:** If Telegram later upgrades your normal group to a supergroup, the bot automatically migrates `active_group_id`, `gifts.source_chat_id`, and `gift_messages.chat_id` atomically and logs a `supergroup_migrated` notice. Update your `ALLOWED_GROUP_ID` Worker secret with the new ID when convenient so restarts stay aligned.

---

## 5. Local Development & Testing

Copy `.dev.vars.example` to `.dev.vars` (never commit `.dev.vars`) and fill in your local test values:

```bash
cp .dev.vars.example .dev.vars
npm run dev
```

Run type-checking and the zero-dependency Node 24 test suite (backed by `node:test` and `node:sqlite`):

```bash
npm run typecheck
npm test
```

---

## 6. Weekly D1 Backup via GitHub Actions ($0, No Credit Card)

Create `.github/workflows/d1-backup.yml` in a **private** repository and configure two GitHub Actions secrets (`CLOUDFLARE_API_TOKEN` with D1 Read permission and `CLOUDFLARE_ACCOUNT_ID`):

```yaml
name: Weekly D1 Backup

on:
  schedule:
    - cron: '0 3 * * 0' # Every Sunday at 03:00 UTC
  workflow_dispatch:

jobs:
  backup:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '24'
      - name: Export D1 SQL dump
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
        run: |
          mkdir -p backups
          npx wrangler d1 export giftbot --remote --output="backups/giftbot-$(date -u +%Y%m%d).sql"
      - name: Upload backup artifact (90-day retention)
        uses: actions/upload-artifact@v4
        with:
          name: giftbot-d1-backup-${{ github.run_id }}
          path: backups/*.sql
          retention-days: 90
```

---

## 7. Automatic Deployment (GitHub Actions)

[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) automatically deploys the Worker on every push to `main` (and supports manual runs via `workflow_dispatch`):

1. Runs `npm run typecheck` and `npm test`.
2. Applies pending remote D1 migrations to `giftbot-db` (`npx wrangler d1 migrations apply giftbot-db --remote`).
3. Deploys the Worker (`npx wrangler deploy`).

To enable it, add these two repository secrets under GitHub **Settings -> Secrets and variables -> Actions**:

- `CLOUDFLARE_API_TOKEN`: A Cloudflare Custom API Token with permissions:
  - `Account -> Workers Scripts: Edit`
  - `Account -> D1: Edit`
  - `Account -> Account Settings: Read`
- `CLOUDFLARE_ACCOUNT_ID`: Your Cloudflare Account ID (copy it from the Cloudflare Dashboard sidebar or run `npx wrangler whoami`).
