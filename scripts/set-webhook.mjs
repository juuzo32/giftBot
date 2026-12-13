#!/usr/bin/env node

const WEBHOOK_SECRET_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;
const TELEGRAM_TOKEN_PATTERN = /^\d+:[A-Za-z0-9_-]{20,}$/;

const GROUP_COMMANDS = [
  { command: 'add', description: 'Add a gift (or reply to a message/photo)' },
  { command: 'list', description: 'Browse and filter the couple gift list' },
  { command: 'settings', description: 'Configure capture mode and currency' },
  { command: 'help', description: 'Show commands and quick tips' },
  { command: 'start', description: 'Initialize the bot in this group' },
];

const PRIVATE_COMMANDS = [
  { command: 'shop', description: 'Browse & secretly claim partner/shared gifts' },
  { command: 'claimed', description: 'View gifts you claimed or purchased' },
  { command: 'list', description: 'Browse the shared gift list' },
  { command: 'add', description: 'Add a gift to the wishlist' },
  { command: 'settings', description: 'View or edit couple settings' },
  { command: 'help', description: 'Show commands and quick tips' },
  { command: 'start', description: 'Start private DM with the bot' },
];

function requireEnv(name) {
  const value = process.env[name];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value.trim();
}

function validateWebhookUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (err) {
    throw new Error(`WEBHOOK_URL is not a valid URL: "${rawUrl}"`, { cause: err });
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`WEBHOOK_URL must use https:// (got "${parsed.protocol}")`);
  }
  return parsed.toString();
}

async function callTelegramApi(botToken, method, payload) {
  const endpoint = `https://api.telegram.org/bot${botToken}/${method}`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: payload === undefined ? '{}' : JSON.stringify(payload),
  });

  let body;
  try {
    body = await response.json();
  } catch (err) {
    throw new Error(
      `Telegram API ${method} returned non-JSON response (HTTP ${response.status})`,
      { cause: err },
    );
  }

  if (!response.ok || !body || body.ok !== true) {
    const code = body?.error_code ?? response.status;
    const description = body?.description ?? response.statusText ?? 'Unknown Telegram API error';
    throw new Error(`Telegram API ${method} failed (${code}): ${description}`);
  }

  return body.result;
}

async function main() {
  const botToken = requireEnv('TELEGRAM_BOT_TOKEN');
  if (!TELEGRAM_TOKEN_PATTERN.test(botToken)) {
    throw new Error(
      'TELEGRAM_BOT_TOKEN does not match Telegram BotFather format "<digits>:<secret>"',
    );
  }

  const webhookUrl = validateWebhookUrl(requireEnv('WEBHOOK_URL'));
  const webhookSecretToken = requireEnv('WEBHOOK_SECRET_TOKEN');
  if (!WEBHOOK_SECRET_PATTERN.test(webhookSecretToken)) {
    throw new Error(
      'WEBHOOK_SECRET_TOKEN must be 1-256 characters matching [A-Za-z0-9_-]',
    );
  }

  console.log('1/4 Fetching bot identity via getMe...');
  const botInfo = await callTelegramApi(botToken, 'getMe');
  const compactBotInfoJson = JSON.stringify(botInfo);

  console.log(`    Authenticated as @${botInfo.username} (id=${botInfo.id})`);
  console.log('');
  console.log('Copy this compact JSON into `npx wrangler secret put BOT_INFO_JSON`:');
  console.log(compactBotInfoJson);
  console.log('');

  console.log(`2/4 Registering webhook at ${webhookUrl}...`);
  await callTelegramApi(botToken, 'setWebhook', {
    url: webhookUrl,
    secret_token: webhookSecretToken,
    allowed_updates: ['message', 'callback_query', 'my_chat_member'],
  });
  console.log('    Webhook registered with secret_token and allowed_updates.');

  console.log('3/4 Setting group chat commands (all_group_chats)...');
  await callTelegramApi(botToken, 'setMyCommands', {
    scope: { type: 'all_group_chats' },
    commands: GROUP_COMMANDS,
  });
  console.log(`    Registered ${GROUP_COMMANDS.length} group commands.`);

  console.log('4/4 Setting private DM commands (all_private_chats)...');
  await callTelegramApi(botToken, 'setMyCommands', {
    scope: { type: 'all_private_chats' },
    commands: PRIVATE_COMMANDS,
  });
  console.log(`    Registered ${PRIVATE_COMMANDS.length} private DM commands.`);

  console.log('');
  console.log('Done! Telegram webhook and command menus are configured.');
}

main().catch((err) => {
  console.error(`[set-webhook] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
