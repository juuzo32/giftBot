import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { InlineKeyboard } from 'grammy';
import type {
  BotFullInfo,
  InlineKeyboardButton,
  InlineKeyboardMarkup,
  Message,
  Update,
  User,
} from 'grammy/types';
import { createBot } from '../src/bot/createBot.ts';
import { createRepositories } from '../src/db/client.ts';
import { handleFetch, handleScheduled } from '../src/index.ts';
import type { AppConfig, Env, Repositories } from '../src/types.ts';
import { createTestDb, type TestDbHandle } from './helpers/d1-mock.ts';

// ---------------------------------------------------------------------------
// Constants & Shared Fixtures
// ---------------------------------------------------------------------------

const GROUP_ID = -1001111222333;
const MIGRATED_SUPERGROUP_ID = -1009998887776;
const UNRELATED_GROUP_ID = -1005554443332;
const PARTNER_A_ID = 1001;
const PARTNER_B_ID = 2002;
const STRANGER_ID = 9999;
const WEBHOOK_SECRET = 'test_webhook_secret_token_12345';
const BOT_TOKEN = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ123456';
const MINI_APP_URL = 'https://giftbot.example/app';
const MINI_APP_SHORT_NAME = 'app';
const BOT_USERNAME = 'couple_gift_test_bot';

const BOT_INFO: BotFullInfo = {
  id: 777000,
  is_bot: true,
  first_name: 'CoupleGiftBot',
  username: BOT_USERNAME,
  can_join_groups: true,
  can_read_all_group_messages: true,
  supports_inline_queries: false,
  supports_guest_queries: false,
  needs_inline_query_location: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  has_topic_sidebar: false,
  can_manage_bots: false,
  supports_join_request_queries: false,
};

const ALICE: User = {
  id: PARTNER_A_ID,
  is_bot: false,
  first_name: 'Alice',
  username: 'alice',
};

const BOB: User = {
  id: PARTNER_B_ID,
  is_bot: false,
  first_name: 'Bob',
  username: 'bob',
};

const STRANGER: User = {
  id: STRANGER_ID,
  is_bot: false,
  first_name: 'Mallory',
  username: 'mallory',
};

const TEST_CONFIG: AppConfig = {
  telegramBotToken: BOT_TOKEN,
  webhookSecretToken: WEBHOOK_SECRET,
  allowedGroupId: GROUP_ID,
  allowedUserIds: [PARTNER_A_ID, PARTNER_B_ID] as const,
  botInfo: BOT_INFO,
  defaultCurrency: 'MDL',
  defaultTimezone: 'Europe/Chisinau',
  miniAppUrl: MINI_APP_URL,
  miniAppShortName: MINI_APP_SHORT_NAME,
};

function makeEnv(db: D1Database): Env {
  return {
    DB: db,
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    WEBHOOK_SECRET_TOKEN: WEBHOOK_SECRET,
    ALLOWED_GROUP_ID: String(GROUP_ID),
    ALLOWED_USER_IDS: `${PARTNER_A_ID},${PARTNER_B_ID}`,
    BOT_INFO_JSON: JSON.stringify(BOT_INFO),
    DEFAULT_CURRENCY: 'MDL',
    DEFAULT_TIMEZONE: 'Europe/Chisinau',
    MINI_APP_URL,
    MINI_APP_SHORT_NAME,
  };
}

// ---------------------------------------------------------------------------
// Mock Telegram Harness
// ---------------------------------------------------------------------------

interface CapturedApiCall {
  method: string;
  payload: Record<string, unknown>;
}

interface BotHarness {
  handle: TestDbHandle;
  repos: Repositories;
  bot: ReturnType<typeof createBot>;
  calls: CapturedApiCall[];
  clearCalls: () => void;
  failNextMethod: (method: string, errorCode: number, description: string) => void;
  sendGroupMessage: (
    from: User,
    text: string,
    opts?: {
      chatId?: number;
      messageId?: number;
      replyToMessage?: Partial<Message>;
      forwardOrigin?: Message['forward_origin'];
    },
  ) => Promise<number>;
  sendGroupPhoto: (
    from: User,
    fileUniqueId: string,
    opts?: {
      chatId?: number;
      messageId?: number;
      caption?: string;
      mediaGroupId?: string;
      replyToMessage?: Partial<Message>;
    },
  ) => Promise<number>;
  sendDmMessage: (
    from: User,
    text: string,
    opts?: {
      messageId?: number;
      replyToMessage?: Partial<Message>;
    },
  ) => Promise<number>;
  tapCallback: (
    from: User,
    chatId: number,
    chatType: 'supergroup' | 'group' | 'private',
    messageId: number,
    data: string,
  ) => Promise<void>;
  sendUpdate: (update: Update) => Promise<void>;
  close: () => void;
}

function makeBotCommandEntities(text: string): Message['entities'] | undefined {
  const match = /^\/[a-z0-9_]+(?:@[a-z0-9_]+)?/i.exec(text);
  if (!match) {
    return undefined;
  }
  return [{ type: 'bot_command', offset: 0, length: match[0].length }];
}

function createHarness(): BotHarness {
  const handle = createTestDb();
  const repos = createRepositories(handle.db);
  const bot = createBot(TEST_CONFIG, repos);

  const calls: CapturedApiCall[] = [];
  let nextUpdateId = 1;
  let nextUserMsgId = 100;
  let nextBotMsgId = 5000;
  let nextCallbackId = 1;

  const pendingFailures = new Map<string, { errorCode: number; description: string }>();

  bot.api.config.use(async (_prev, method, payload) => {
    const rawPayload = (payload ?? {}) as Record<string, unknown>;
    calls.push({ method, payload: structuredClone(rawPayload) });

    const failure = pendingFailures.get(method);
    if (failure) {
      pendingFailures.delete(method);
      return {
        ok: false,
        error_code: failure.errorCode,
        description: failure.description,
      } as never;
    }

    if (method === 'sendMessage') {
      const msgId = nextBotMsgId++;
      const chatId = Number(rawPayload.chat_id);
      const chatType = chatId < 0 ? 'supergroup' : 'private';
      return {
        ok: true,
        result: {
          message_id: msgId,
          date: Math.floor(Date.now() / 1000),
          chat: { id: chatId, type: chatType },
          from: BOT_INFO,
          text: String(rawPayload.text ?? ''),
        },
      } as never;
    }

    if (method === 'editMessageText') {
      const chatId = Number(rawPayload.chat_id ?? 0);
      const messageId = Number(rawPayload.message_id ?? 0);
      return {
        ok: true,
        result: {
          message_id: messageId,
          date: Math.floor(Date.now() / 1000),
          chat: { id: chatId, type: chatId < 0 ? 'supergroup' : 'private' },
          from: BOT_INFO,
          text: String(rawPayload.text ?? ''),
        },
      } as never;
    }

    return { ok: true, result: true } as never;
  });

  async function sendUpdate(update: Update): Promise<void> {
    await bot.handleUpdate(update);
  }

  async function sendGroupMessage(
    from: User,
    text: string,
    opts?: {
      chatId?: number;
      messageId?: number;
      replyToMessage?: Partial<Message>;
      forwardOrigin?: Message['forward_origin'];
    },
  ): Promise<number> {
    const msgId = opts?.messageId ?? nextUserMsgId++;
    const chatId = opts?.chatId ?? GROUP_ID;
    const entities = makeBotCommandEntities(text);
    const message: Record<string, unknown> = {
      message_id: msgId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: chatId, type: 'supergroup', title: 'Couple Group' },
      from,
      text,
    };
    if (entities) {
      message.entities = entities;
    }
    if (opts?.replyToMessage) {
      message.reply_to_message = {
        message_id: opts.replyToMessage.message_id ?? 1,
        date: Math.floor(Date.now() / 1000),
        chat: { id: chatId, type: 'supergroup', title: 'Couple Group' },
        from: opts.replyToMessage.from ?? BOT_INFO,
        ...opts.replyToMessage,
      };
    }
    if (opts?.forwardOrigin) {
      message.forward_origin = opts.forwardOrigin;
    }

    await sendUpdate({
      update_id: nextUpdateId++,
      message,
    } as unknown as Update);
    return msgId;
  }

  async function sendGroupPhoto(
    from: User,
    fileUniqueId: string,
    opts?: {
      chatId?: number;
      messageId?: number;
      caption?: string;
      mediaGroupId?: string;
      replyToMessage?: Partial<Message>;
    },
  ): Promise<number> {
    const msgId = opts?.messageId ?? nextUserMsgId++;
    const chatId = opts?.chatId ?? GROUP_ID;
    const message: Record<string, unknown> = {
      message_id: msgId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: chatId, type: 'supergroup', title: 'Couple Group' },
      from,
      photo: [
        {
          file_id: `file_small_${fileUniqueId}`,
          file_unique_id: `${fileUniqueId}_sm`,
          width: 90,
          height: 90,
        },
        {
          file_id: `file_large_${fileUniqueId}`,
          file_unique_id: fileUniqueId,
          width: 1080,
          height: 1080,
        },
      ],
    };
    if (opts?.caption !== undefined) {
      message.caption = opts.caption;
      const entities = makeBotCommandEntities(opts.caption);
      if (entities) {
        message.caption_entities = entities;
      }
    }
    if (opts?.mediaGroupId !== undefined) {
      message.media_group_id = opts.mediaGroupId;
    }
    if (opts?.replyToMessage) {
      message.reply_to_message = opts.replyToMessage;
    }

    await sendUpdate({
      update_id: nextUpdateId++,
      message,
    } as unknown as Update);
    return msgId;
  }

  async function sendDmMessage(
    from: User,
    text: string,
    opts?: {
      messageId?: number;
      replyToMessage?: Partial<Message>;
    },
  ): Promise<number> {
    const msgId = opts?.messageId ?? nextUserMsgId++;
    const chatId = from.id;
    const entities = makeBotCommandEntities(text);
    const message: Record<string, unknown> = {
      message_id: msgId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: chatId, type: 'private', first_name: from.first_name },
      from,
      text,
    };
    if (entities) {
      message.entities = entities;
    }
    if (opts?.replyToMessage) {
      message.reply_to_message = {
        message_id: opts.replyToMessage.message_id ?? 1,
        date: Math.floor(Date.now() / 1000),
        chat: { id: chatId, type: 'private', first_name: from.first_name },
        from: opts.replyToMessage.from ?? BOT_INFO,
        ...opts.replyToMessage,
      };
    }

    await sendUpdate({
      update_id: nextUpdateId++,
      message,
    } as unknown as Update);
    return msgId;
  }

  async function tapCallback(
    from: User,
    chatId: number,
    chatType: 'supergroup' | 'group' | 'private',
    messageId: number,
    data: string,
  ): Promise<void> {
    await sendUpdate({
      update_id: nextUpdateId++,
      callback_query: {
        id: `cbq_${nextCallbackId++}`,
        from,
        chat_instance: `inst_${chatId}`,
        data,
        message: {
          message_id: messageId,
          date: Math.floor(Date.now() / 1000),
          chat:
            chatType === 'private'
              ? { id: chatId, type: 'private', first_name: from.first_name }
              : { id: chatId, type: chatType, title: 'Couple Group' },
          from: BOT_INFO,
          text: 'placeholder',
        },
      },
    });
  }

  return {
    handle,
    repos,
    bot,
    calls,
    clearCalls: () => {
      calls.length = 0;
    },
    failNextMethod: (method, errorCode, description) => {
      pendingFailures.set(method, { errorCode, description });
    },
    sendGroupMessage,
    sendGroupPhoto,
    sendDmMessage,
    tapCallback,
    sendUpdate,
    close: () => {
      handle.close();
    },
  };
}

function extractInlineButtons(markup: unknown): InlineKeyboardButton[] {
  if (!markup || typeof markup !== 'object') {
    return [];
  }
  const kb = markup as InlineKeyboardMarkup | InlineKeyboard;
  const rows = 'inline_keyboard' in kb ? kb.inline_keyboard : [];
  return rows.flat();
}

function extractCallbackDataStrings(markup: unknown): string[] {
  return extractInlineButtons(markup)
    .filter((btn): btn is InlineKeyboardButton.CallbackButton => 'callback_data' in btn)
    .map((btn) => btn.callback_data);
}

function extractUrlButtons(markup: unknown): InlineKeyboardButton.UrlButton[] {
  return extractInlineButtons(markup).filter(
    (btn): btn is InlineKeyboardButton.UrlButton => 'url' in btn,
  );
}

function extractWebAppButtons(markup: unknown): InlineKeyboardButton.WebAppButton[] {
  return extractInlineButtons(markup).filter(
    (btn): btn is InlineKeyboardButton.WebAppButton => 'web_app' in btn,
  );
}

function getLastCall(calls: CapturedApiCall[], method: string): CapturedApiCall {
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    if (calls[i].method === method) {
      return calls[i];
    }
  }
  throw new Error(
    `Expected at least one "${method}" call, captured: [${calls.map((c) => c.method).join(', ')}]`,
  );
}

// ---------------------------------------------------------------------------
// 1. Webhook HTTP & Access Control (src/index.ts + middleware.ts)
// ---------------------------------------------------------------------------

describe('Webhook HTTP & access control', () => {
  it('handles /health, 404 routes, secret-token 401 before JSON parse, and drops unauthorized users silently', async () => {
    const handle = createTestDb();
    const originalFetch = globalThis.fetch;
    const outboundFetches: string[] = [];

    globalThis.fetch = (async (input: string | URL | Request) => {
      outboundFetches.push(String(input));
      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof globalThis.fetch;

    try {
      const env = makeEnv(handle.db);
      const execCtx = {} as ExecutionContext;

      const healthRes = await handleFetch(
        new Request('https://giftbot.example/health', { method: 'GET' }),
        env,
        execCtx,
      );
      assert.equal(healthRes.status, 200);
      assert.deepEqual(await healthRes.json(), { ok: true });

      const notFound1 = await handleFetch(
        new Request('https://giftbot.example/unknown', { method: 'GET' }),
        env,
        execCtx,
      );
      assert.equal(notFound1.status, 404);

      const missingSecretRes = await handleFetch(
        new Request('https://giftbot.example/webhook', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{malformed-json',
        }),
        env,
        execCtx,
      );
      assert.equal(missingSecretRes.status, 401);

      const wrongSecretRes = await handleFetch(
        new Request('https://giftbot.example/webhook', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Telegram-Bot-Api-Secret-Token': 'wrong_secret',
          },
          body: '{malformed-json',
        }),
        env,
        execCtx,
      );
      assert.equal(wrongSecretRes.status, 401);

      const unauthGroupUpdate: Update = {
        update_id: 1,
        message: {
          message_id: 10,
          date: Math.floor(Date.now() / 1000),
          chat: { id: GROUP_ID, type: 'supergroup', title: 'Couple Group' },
          from: STRANGER,
          text: '/start',
          entities: [{ type: 'bot_command', offset: 0, length: 6 }],
        },
      };
      const unauthGroupRes = await handleFetch(
        new Request('https://giftbot.example/webhook', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET,
          },
          body: JSON.stringify(unauthGroupUpdate),
        }),
        env,
        execCtx,
      );
      assert.equal(unauthGroupRes.status, 200);
      assert.equal(outboundFetches.length, 0);
    } finally {
      globalThis.fetch = originalFetch;
      handle.close();
    }
  });

  it('auto-leaves unrelated groups on my_chat_member and migrates active_group_id on migrate_to_chat_id', async () => {
    const h = createHarness();
    try {
      await h.sendGroupMessage(ALICE, '/app', { chatId: UNRELATED_GROUP_ID });
      assert.equal(h.calls.length, 0);

      await h.sendUpdate({
        update_id: 9001,
        my_chat_member: {
          chat: { id: UNRELATED_GROUP_ID, type: 'supergroup', title: 'Random Group' },
          from: STRANGER,
          date: Math.floor(Date.now() / 1000),
          old_chat_member: { status: 'left', user: BOT_INFO },
          new_chat_member: { status: 'member', user: BOT_INFO },
        },
      });
      assert.equal(h.calls.length, 1);
      assert.equal(h.calls[0].method, 'leaveChat');
      assert.equal(h.calls[0].payload.chat_id, UNRELATED_GROUP_ID);

      // Group migrates to supergroup -> updates group_settings.active_group_id
      h.clearCalls();
      await h.sendUpdate({
        update_id: 9002,
        message: {
          message_id: 300,
          date: Math.floor(Date.now() / 1000),
          chat: { id: GROUP_ID, type: 'group', title: 'Couple Group' },
          from: ALICE,
          migrate_to_chat_id: MIGRATED_SUPERGROUP_ID,
        },
      });
      assert.equal(h.calls.length, 0);

      const settings = await h.repos.settings.getGroupSettings();
      assert.equal(settings?.active_group_id, MIGRATED_SUPERGROUP_ID);

      await h.sendGroupMessage(ALICE, '/app', { chatId: GROUP_ID });
      assert.equal(h.calls.length, 0);

      await h.sendGroupMessage(ALICE, '/app', { chatId: MIGRATED_SUPERGROUP_ID });
      const migratedSend = getLastCall(h.calls, 'sendMessage');
      assert.equal(migratedSend.payload.chat_id, MIGRATED_SUPERGROUP_ID);
      assert.match(String(migratedSend.payload.text), /Gift Gallery/);
      assert.ok(
        h.calls.some(
          (c) => c.method === 'deleteMessage' && c.payload.chat_id === MIGRATED_SUPERGROUP_ID,
        ),
      );
    } finally {
      h.close();
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Onboarding & Mini App Launchers (onboarding.ts)
// ---------------------------------------------------------------------------

describe('Onboarding & Mini App launchers', () => {
  it('handles group /app, group /start, DM /app, DM /start pairing & item_<id> deep links, and removes legacy commands', async () => {
    const h = createHarness();
    try {
      // Group /app posts single-window panel with only Direct Link URL, and deletes /app command
      const appCmdMsgId = await h.sendGroupMessage(ALICE, '/app');
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === appCmdMsgId),
      );
      const appCall = getLastCall(h.calls, 'sendMessage');
      const appUrlBtns = extractUrlButtons(appCall.payload.reply_markup);
      assert.equal(appUrlBtns.length, 1);
      assert.ok(
        appUrlBtns.some(
          (b) =>
            b.text.includes('Open Gift Gallery') &&
            b.url === `https://t.me/${BOT_USERNAME}/${MINI_APP_SHORT_NAME}`,
        ),
      );
      const appCbs = extractCallbackDataStrings(appCall.payload.reply_markup);
      assert.deepEqual(appCbs, []);

      // Group /start replaces previous panel, deletes /start command, and includes both Mini App + Start DM buttons
      h.clearCalls();
      const startCmdMsgId = await h.sendGroupMessage(BOB, '/start');
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === startCmdMsgId),
      );
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === 5000),
      );
      const startCall = getLastCall(h.calls, 'sendMessage');
      const startUrls = extractUrlButtons(startCall.payload.reply_markup);
      assert.ok(
        startUrls.some((b) => b.url === `https://t.me/${BOT_USERNAME}/${MINI_APP_SHORT_NAME}`),
      );
      assert.ok(
        startUrls.some((b) => b.url === `https://t.me/${BOT_USERNAME}?start=pair`),
      );

      // DM /start records dm_chat_id and sends web_app button
      h.clearCalls();
      await h.sendDmMessage(ALICE, '/start pair');
      await h.sendDmMessage(BOB, '/start');
      assert.equal((await h.repos.settings.getUserById(PARTNER_A_ID))?.dm_chat_id, PARTNER_A_ID);
      assert.equal((await h.repos.settings.getUserById(PARTNER_B_ID))?.dm_chat_id, PARTNER_B_ID);
      const dmStartWebApps = extractWebAppButtons(
        getLastCall(h.calls, 'sendMessage').payload.reply_markup,
      );
      assert.equal(dmStartWebApps[0]?.web_app.url, MINI_APP_URL);

      // DM /app sends web_app button
      h.clearCalls();
      await h.sendDmMessage(ALICE, '/app');
      const dmAppWebApps = extractWebAppButtons(
        getLastCall(h.calls, 'sendMessage').payload.reply_markup,
      );
      assert.equal(dmAppWebApps[0]?.web_app.url, MINI_APP_URL);

      // DM /start item_42 sends web_app button with ?gift=42
      h.clearCalls();
      await h.sendDmMessage(ALICE, '/start item_42');
      const itemWebApps = extractWebAppButtons(
        getLastCall(h.calls, 'sendMessage').payload.reply_markup,
      );
      assert.equal(itemWebApps[0]?.web_app.url, `${MINI_APP_URL}?gift=42`);

      // Legacy removed commands produce zero bot replies
      for (const legacy of ['/list', '/shop', '/claimed', '/settings', '/p1', '/price 100']) {
        h.clearCalls();
        await h.sendGroupMessage(ALICE, legacy);
        assert.equal(h.calls.length, 0, `Removed command "${legacy}" should not trigger bot replies`);
      }

      // ui:close deletes panel and clears active_panel_message_id
      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', 5001, 'ui:close');
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === 5001),
      );
      assert.equal((await h.repos.settings.getGroupSettings())?.active_panel_message_id, null);
    } finally {
      h.close();
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Zero-Clutter Capture Inbox & Album Coalescing (capture.ts)
// ---------------------------------------------------------------------------

describe('Capture inbox, immediate prompt cleanup & album coalescing', () => {
  it('ignores casual group chat, prompts on URL, deletes prompt & reacts 🎉 on save, and deletes on dismiss', async () => {
    const h = createHarness();
    try {
      await h.sendGroupMessage(ALICE, 'Hey love, what should we cook tonight?');
      assert.equal(h.calls.length, 0);

      // URL in prompt mode -> posts 1 prompt message
      const urlMsgId = await h.sendGroupMessage(
        ALICE,
        'Look at this kettle https://shop.example/kettle?utm_source=ig&fbclid=xyz 890 MDL',
      );
      assert.equal(h.calls.length, 1);
      const promptCall = getLastCall(h.calls, 'sendMessage');
      assert.match(String(promptCall.payload.text), /Save this gift\?/);
      const promptBtns = extractInlineButtons(promptCall.payload.reply_markup);
      assert.deepEqual(
        promptBtns.map((b) => b.text),
        ['👤 My List', '💑 Shared', '✖️ Dismiss'],
      );

      // Tapping My List saves gift, deletes prompt immediately, and reacts 🎉 on source message
      const promptBotMsgId = 5000;
      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', promptBotMsgId, `cp:u:${urlMsgId}`);
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === promptBotMsgId),
      );
      const reactionCall = getLastCall(h.calls, 'setMessageReaction');
      assert.equal(reactionCall.payload.chat_id, GROUP_ID);
      assert.equal(reactionCall.payload.message_id, urlMsgId);
      assert.deepEqual(reactionCall.payload.reaction, [{ type: 'emoji', emoji: '🎉' }]);
      assert.equal(
        getLastCall(h.calls, 'answerCallbackQuery').payload.text,
        '✅ Saved to My List!',
      );

      const listed = await h.repos.gifts.listGroupGifts();
      assert.equal(listed.total, 1);
      assert.equal(listed.items[0].normalized_url, 'https://shop.example/kettle');
      assert.equal(listed.items[0].price_minor, 89000);

      // Group notification sent with "A new gift was added by Alice" and "Open the Gift" button
      const notifyCalls = h.calls.filter((c) => c.method === 'sendMessage');
      assert.equal(notifyCalls.length, 1);
      assert.equal(notifyCalls[0].payload.chat_id, GROUP_ID);
      assert.match(String(notifyCalls[0].payload.text), /A new gift was added by Alice/);
      assert.match(String(notifyCalls[0].payload.text), /Look at this kettle/);
      assert.match(String(notifyCalls[0].payload.text), /890 MDL/);
      assert.match(String(notifyCalls[0].payload.text), /shop\.example/);
      const notifyBtns = extractUrlButtons(notifyCalls[0].payload.reply_markup);
      assert.deepEqual(notifyBtns, [
        {
          text: '🎁 Open the Gift',
          url: `https://t.me/${BOT_USERNAME}/${MINI_APP_SHORT_NAME}?startapp=gift_${listed.items[0].id}`,
        },
      ]);

      // Dismiss deletes prompt without saving or notifying
      h.clearCalls();
      const urlMsgId2 = await h.sendGroupMessage(BOB, 'Article https://news.example/story');
      const promptMsg2Id = 5002;
      h.clearCalls();
      await h.tapCallback(BOB, GROUP_ID, 'supergroup', promptMsg2Id, `cp:x:${urlMsgId2}`);
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === promptMsg2Id),
      );
      assert.equal(h.calls.filter((c) => c.method === 'sendMessage').length, 0);
      assert.equal((await h.repos.gifts.listGroupGifts()).total, 1);
    } finally {
      h.close();
    }
  });

  it('supports /add (group 🎉 reaction, reaction fallback, DM web_app confirm, reply-to, and caption)', async () => {
    const h = createHarness();
    try {
      // Group /add saves gift, reacts 🎉, and posts group notification with Open the Gift button
      const addMsgId = await h.sendGroupMessage(
        ALICE,
        '/add Espresso tamper https://coffee.example/tamper?utm_medium=social 450 MDL',
      );
      const reaction = getLastCall(h.calls, 'setMessageReaction');
      assert.equal(reaction.payload.message_id, addMsgId);
      assert.deepEqual(reaction.payload.reaction, [{ type: 'emoji', emoji: '🎉' }]);

      const gifts = await h.repos.gifts.listGroupGifts();
      assert.equal(gifts.total, 1);
      assert.equal(gifts.items[0].normalized_url, 'https://coffee.example/tamper');
      assert.equal(gifts.items[0].price_minor, 45000);

      const addNotifyCalls = h.calls.filter((c) => c.method === 'sendMessage');
      assert.equal(addNotifyCalls.length, 1);
      assert.equal(addNotifyCalls[0].payload.chat_id, GROUP_ID);
      assert.match(String(addNotifyCalls[0].payload.text), /A new gift was added by Alice/);
      assert.match(String(addNotifyCalls[0].payload.text), /Espresso tamper/);
      assert.match(String(addNotifyCalls[0].payload.text), /450 MDL/);
      assert.match(String(addNotifyCalls[0].payload.text), /coffee\.example/);
      assert.deepEqual(extractUrlButtons(addNotifyCalls[0].payload.reply_markup), [
        {
          text: '🎁 Open the Gift',
          url: `https://t.me/${BOT_USERNAME}/${MINI_APP_SHORT_NAME}?startapp=gift_${gifts.items[0].id}`,
        },
      ]);

      // Reply-to-message /add with reaction failure falls back to ephemeral confirmation + group notification
      h.clearCalls();
      h.failNextMethod('setMessageReaction', 400, 'Bad Request: REACTION_INVALID');
      await h.sendGroupMessage(BOB, '/add', {
        replyToMessage: {
          message_id: 777,
          from: ALICE,
          text: 'Ceramic vase https://home.example/vase 320 MDL',
        },
      });
      const fallbackSends = h.calls.filter((c) => c.method === 'sendMessage');
      assert.equal(fallbackSends.length, 2);
      assert.match(String(fallbackSends[0].payload.text), /✅ Saved:.*Ceramic vase/);
      assert.match(String(fallbackSends[1].payload.text), /A new gift was added by Bob/);
      assert.match(String(fallbackSends[1].payload.text), /Ceramic vase/);
      const ephCount = h.handle.sqlite
        .prepare('SELECT COUNT(*) as c FROM ephemeral_messages')
        .get() as { c: number };
      assert.equal(ephCount.c, 1);

      // Private DM /add confirms with Mini App web_app deep link and notifies active group
      h.clearCalls();
      await h.sendDmMessage(ALICE, '/add Perfume 1200 MDL');
      const dmConfirm = h.calls.find(
        (c) => c.method === 'sendMessage' && c.payload.chat_id === PARTNER_A_ID,
      );
      assert.ok(dmConfirm);
      assert.match(String(dmConfirm.payload.text), /Perfume/);
      const webAppBtns = extractWebAppButtons(dmConfirm.payload.reply_markup);
      assert.match(webAppBtns[0]?.web_app.url ?? '', /\?gift=\d+$/);

      const groupNotifyFromDm = h.calls.find(
        (c) => c.method === 'sendMessage' && c.payload.chat_id === GROUP_ID,
      );
      assert.ok(groupNotifyFromDm);
      assert.match(String(groupNotifyFromDm.payload.text), /A new gift was added by Alice/);
      assert.match(String(groupNotifyFromDm.payload.text), /Perfume/);
      assert.match(String(groupNotifyFromDm.payload.text), /1200 MDL/);
    } finally {
      h.close();
    }
  });

  it('coalesces multi-photo media_group_id albums into 1 gift + 2 media rows without duplicate prompts', async () => {
    const h = createHarness();
    try {
      const firstPhotoMsgId = await h.sendGroupPhoto(ALICE, 'album_p_1', {
        caption: 'Wool scarf 600 MDL',
        mediaGroupId: 'mg_prompt_1',
      });
      assert.equal(h.calls.length, 1);
      assert.equal(h.calls[0].method, 'sendMessage');

      await h.sendGroupPhoto(ALICE, 'album_p_2', {
        mediaGroupId: 'mg_prompt_1',
      });
      assert.equal(h.calls.filter((c) => c.method === 'sendMessage').length, 1);

      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', 5000, `cp:s:${firstPhotoMsgId}`);
      const gifts = await h.repos.gifts.listGroupGifts();
      assert.equal(gifts.total, 1);
      assert.equal(gifts.items[0].owner_type, 'shared');
      assert.equal(gifts.items[0].media.length, 2);

      // Photo gift sends sendPhoto notification (not sendMessage)
      const photoNotify = getLastCall(h.calls, 'sendPhoto');
      assert.equal(photoNotify.payload.chat_id, GROUP_ID);
      assert.equal(photoNotify.payload.photo, 'file_large_album_p_1');
      assert.match(String(photoNotify.payload.caption), /A new gift was added by Alice/);
      assert.match(String(photoNotify.payload.caption), /Wool scarf/);
      assert.match(String(photoNotify.payload.caption), /💑 Shared/);
      assert.match(String(photoNotify.payload.caption), /600 MDL/);
      assert.deepEqual(extractUrlButtons(photoNotify.payload.reply_markup), [
        {
          text: '🎁 Open the Gift',
          url: `https://t.me/${BOT_USERNAME}/${MINI_APP_SHORT_NAME}?startapp=gift_${gifts.items[0].id}`,
        },
      ]);
      assert.equal(h.calls.filter((c) => c.method === 'sendMessage').length, 0);

      // Late sibling photo coalesces silently into the saved gift without duplicate notification
      h.clearCalls();
      await h.sendGroupPhoto(ALICE, 'album_p_3', {
        mediaGroupId: 'mg_prompt_1',
      });
      assert.equal(h.calls.length, 0);
      assert.equal((await h.repos.gifts.getGroupGiftById(gifts.items[0].id))?.media.length, 3);
    } finally {
      h.close();
    }
  });

  it('schedules ephemeral_messages for capture prompts, cancels on cp:u/cp:x, and sweeps expired rows', async () => {
    const h = createHarness();
    try {
      const urlMsg1 = await h.sendGroupMessage(ALICE, 'Check https://shop.example/item-1');
      const count1 = h.handle.sqlite
        .prepare('SELECT COUNT(*) as c FROM ephemeral_messages WHERE chat_id = ? AND message_id = ?')
        .get(GROUP_ID, 5000) as { c: number };
      assert.equal(count1.c, 1);

      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', 5000, `cp:u:${urlMsg1}`);
      const count1After = h.handle.sqlite
        .prepare('SELECT COUNT(*) as c FROM ephemeral_messages WHERE chat_id = ? AND message_id = ?')
        .get(GROUP_ID, 5000) as { c: number };
      assert.equal(count1After.c, 0);

      // Expired prompt swept lazily on next group update
      await h.sendGroupMessage(ALICE, 'Check https://shop.example/item-2');
      const pendingPromptRow = h.handle.sqlite
        .prepare('SELECT message_id FROM ephemeral_messages ORDER BY message_id DESC LIMIT 1')
        .get() as { message_id: number };
      const prompt2MsgId = pendingPromptRow.message_id;
      h.handle.sqlite
        .prepare("UPDATE ephemeral_messages SET delete_after = datetime('now', '-5 minutes') WHERE message_id = ?")
        .run(prompt2MsgId);

      h.clearCalls();
      await h.sendGroupMessage(BOB, 'Just chatting');
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === prompt2MsgId),
      );

      // Cron sweeps expired rows
      await h.repos.ephemeral.schedule(GROUP_ID, 5099, -60);
      h.clearCalls();
      const sweptCount = await handleScheduled(
        {
          cron: '0 * * * *',
          scheduledTime: Date.now(),
          noRetry: () => {},
        } as ScheduledController,
        makeEnv(h.handle.db),
        {} as ExecutionContext,
        { api: h.bot.api, repos: h.repos },
      );
      assert.equal(sweptCount, 1);
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === 5099),
      );
    } finally {
      h.close();
    }
  });

  it('extracts og:image preview photos and page titles for URL gifts in /add, #gift auto-save, and capture prompt callbacks', async () => {
    const h = createHarness();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const target = String(input);
      if (target.includes('preview.example/mug')) {
        return new Response(
          '<html><head><meta property="og:title" content="Store Page Mug Title | preview.example"><meta property="og:image" content="https://cdn.preview.example/mug.jpg"></head></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      if (target.includes('preview.example/lamp')) {
        return new Response(
          '<html><head><meta name="twitter:image" content="https://cdn.preview.example/lamp.png"></head></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      if (target.includes('preview.example/book')) {
        return new Response(
          '<html><head><meta property="og:image" content="https://cdn.preview.example/book.webp"></head></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      if (target.includes('enter.online/aparate-de-coafat/ondulatoare/remington-ci5538-cilindrica-black')) {
        return new Response(
          '<html><head><meta property="og:title" content="Ondulator de păr Remington Ci5538 Cilindrică/ Black | ENTER.ONLINE"><meta property="og:image" content="https://enter.online/cdn/curler.jpg"></head></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      if (target.includes('notitle.example/remington-ci5538-cilindrica-black')) {
        return new Response(
          '<html><head></head></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      return new Response('not found', { status: 404 });
    }) as typeof globalThis.fetch;

    try {
      // 1. /add with explicit title + URL extracts og:image and preserves explicit user title
      await h.sendGroupMessage(ALICE, '/add Ceramic mug https://preview.example/mug 250 MDL');

      // 2. #gift auto-save with URL extracts twitter:image
      await h.sendGroupMessage(ALICE, 'Desk lamp https://preview.example/lamp #gift');

      // 3. Prompt callback cp:u: with URL extracts og:image and falls back to sendMessage when ext sendPhoto fails
      const promptSrcId = await h.sendGroupMessage(ALICE, 'Cool book https://preview.example/book');
      h.clearCalls();
      h.failNextMethod('sendPhoto', 400, 'Bad Request: wrong file identifier/HTTP URL specified');
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', 5000, `cp:u:${promptSrcId}`);
      const failedPhotoAttempt = getLastCall(h.calls, 'sendPhoto');
      assert.equal(failedPhotoAttempt.payload.photo, 'https://cdn.preview.example/book.webp');
      const fallbackNotify = getLastCall(h.calls, 'sendMessage');
      assert.match(String(fallbackNotify.payload.text), /A new gift was added by Alice/);
      assert.match(String(fallbackNotify.payload.text), /Cool book/);

      // 4. Bare URL capture extracts page title when available, and falls back to URL slug when absent
      await h.sendGroupMessage(
        ALICE,
        '/add https://enter.online/aparate-de-coafat/ondulatoare/remington-ci5538-cilindrica-black',
      );
      await h.sendGroupMessage(
        ALICE,
        '/add https://notitle.example/remington-ci5538-cilindrica-black',
      );

      const listed = await h.repos.gifts.listGroupGifts({ pageSize: 10 });
      assert.equal(listed.total, 5);

      const byUrl = new Map(listed.items.map((g) => [g.url, g]));
      assert.equal(byUrl.get('https://preview.example/mug')?.title, 'Ceramic mug');
      assert.equal(
        byUrl.get('https://enter.online/aparate-de-coafat/ondulatoare/remington-ci5538-cilindrica-black')?.title,
        'Ondulator de păr Remington Ci5538 Cilindrică/ Black',
      );
      assert.equal(
        byUrl.get('https://notitle.example/remington-ci5538-cilindrica-black')?.title,
        'remington ci5538 cilindrica black (notitle.example)',
      );

      const mediaFileIds = listed.items
        .map((g) => g.media[0]?.file_id)
        .filter((id): id is string => id !== undefined)
        .sort();
      assert.deepEqual(mediaFileIds, [
        'ext:https://cdn.preview.example/book.webp',
        'ext:https://cdn.preview.example/lamp.png',
        'ext:https://cdn.preview.example/mug.jpg',
        'ext:https://enter.online/cdn/curler.jpg',
      ]);
    } finally {
      globalThis.fetch = originalFetch;
      h.close();
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Static Spoiler Isolation Audit
// ---------------------------------------------------------------------------

describe('Static spoiler isolation audit', () => {
  it('confirms 0 references to gift_claims or repos.claims in gifts.ts, capture.ts, onboarding.ts, notify.ts, and i18n.ts', () => {
    const restrictedFiles = [
      new URL('../src/db/gifts.ts', import.meta.url),
      new URL('../src/bot/handlers/capture.ts', import.meta.url),
      new URL('../src/bot/handlers/onboarding.ts', import.meta.url),
      new URL('../src/bot/notify.ts', import.meta.url),
      new URL('../src/bot/i18n.ts', import.meta.url),
    ];

    for (const fileUrl of restrictedFiles) {
      const content = readFileSync(fileURLToPath(fileUrl.href), 'utf8');
      assert.equal(
        /\bgift_claims\b|\bclaims\b/.test(content),
        false,
        `File ${fileUrl.pathname} must have 0 references to gift_claims or claims`,
      );
    }
  });
});
