import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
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
import {
  buildDmDetailKeyboard,
  buildDmShopMessage,
  buildGroupDetailKeyboard,
  buildGroupListMessage,
  buildQuickSaveKeyboard,
  decodeListCallback,
  decodeShopCallback,
  encodeListCallback,
  encodeShopCallback,
} from '../src/bot/format.ts';
import { createRepositories } from '../src/db/client.ts';
import { handleFetch, handleScheduled } from '../src/index.ts';
import type {
  AppConfig,
  DmGiftView,
  Env,
  GiftWithMedia,
  Repositories,
  UserRow,
} from '../src/types.ts';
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

    if (
      method === 'answerCallbackQuery' ||
      method === 'deleteMessage' ||
      method === 'leaveChat'
    ) {
      return { ok: true, result: true } as never;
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

function assertAllCallbacksWithin64Bytes(callbacks: ReadonlyArray<string>): void {
  for (const data of callbacks) {
    const bytes = Buffer.byteLength(data, 'utf8');
    assert.ok(
      bytes > 0 && bytes <= 64,
      `Callback payload "${data}" must be 1..64 UTF-8 bytes, got ${bytes}`,
    );
  }
}

// ---------------------------------------------------------------------------
// 1. Callback-Prefix & Contract Alignment Audit
// ---------------------------------------------------------------------------

describe('Callback-prefix & 64-byte contract audit', () => {
  it('verifies every callback_data emitted by format.ts is <=64 UTF-8 bytes and handled by the bot', async () => {
    const h = createHarness();
    try {
      // Seed both users & a gift so real handlers execute cleanly against DB rows
      await h.sendDmMessage(ALICE, '/start');
      await h.sendDmMessage(BOB, '/start');
      const { gift } = await h.repos.gifts.createGroupGift({
        ownerType: 'user',
        ownerUserId: PARTNER_B_ID,
        addedByUserId: PARTNER_B_ID,
        title: 'Audit Gift',
        priority: 2,
        priceMinor: 50000,
        currency: 'MDL',
      });

      const users: UserRow[] = await h.repos.settings.listUsers();
      const bigUserId = 9_999_999_999_999;

      // Test worst-case list/shop codec byte lengths and round trips
      const worstListFilter = {
        owner: bigUserId,
        priority: 4 as const,
        sort: 'price_desc' as const,
        page: 9999,
      };
      const encodedList = encodeListCallback(worstListFilter);
      assertAllCallbacksWithin64Bytes([encodedList]);
      assert.deepEqual(decodeListCallback(encodedList), worstListFilter);

      const worstShopFilter = {
        owner: 'partner' as const,
        priority: 4 as const,
        sort: 'price_desc' as const,
        page: 9999,
      };
      const encodedShop = encodeShopCallback(worstShopFilter);
      assertAllCallbacksWithin64Bytes([encodedShop]);
      assert.deepEqual(decodeShopCallback(encodedShop), worstShopFilter);

      const sampleGiftWithMedia: GiftWithMedia = { ...gift, media: [] };
      const dmGiftUnclaimed: DmGiftView = { ...sampleGiftWithMedia, claim: null };
      const dmGiftClaimedByAlice: DmGiftView = {
        ...sampleGiftWithMedia,
        claim: {
          gift_id: gift.id,
          claimed_by_user_id: PARTNER_A_ID,
          state: 'claimed',
          secret_note: null,
          claimed_at: '2026-01-01 00:00:00',
          purchased_at: null,
        },
      };
      const dmGiftPurchasedByAlice: DmGiftView = {
        ...sampleGiftWithMedia,
        claim: {
          ...dmGiftClaimedByAlice.claim!,
          state: 'purchased',
          purchased_at: '2026-01-02 00:00:00',
        },
      };

      const groupList = buildGroupListMessage(
        { items: [sampleGiftWithMedia], total: 10, page: 2, pageSize: 5, totalPages: 2 },
        { owner: 'all', priority: null, sort: 'priority', page: 2 },
        users,
        BOT_USERNAME,
        'MDL',
      );
      const dmShop = buildDmShopMessage(
        { items: [dmGiftUnclaimed], total: 10, page: 2, pageSize: 5, totalPages: 2 },
        { owner: 'all', priority: null, sort: 'priority', page: 2 },
        users,
        'MDL',
      );

      const groupCallbacks = new Set<string>([
        ...extractCallbackDataStrings(buildQuickSaveKeyboard(gift, BOT_USERNAME)),
        ...extractCallbackDataStrings(buildGroupDetailKeyboard(gift, BOT_USERNAME, false)),
        ...extractCallbackDataStrings(buildGroupDetailKeyboard(gift, BOT_USERNAME, true)),
        ...extractCallbackDataStrings(groupList.reply_markup),
      ]);
      assert.ok(groupCallbacks.has('ui:close'), 'Expected ui:close in group callbacks');

      const dmCallbacks = new Set<string>([
        ...extractCallbackDataStrings(buildDmDetailKeyboard(dmGiftUnclaimed, PARTNER_A_ID, true)),
        ...extractCallbackDataStrings(
          buildDmDetailKeyboard(dmGiftClaimedByAlice, PARTNER_A_ID, true),
        ),
        ...extractCallbackDataStrings(
          buildDmDetailKeyboard(dmGiftPurchasedByAlice, PARTNER_A_ID, true),
        ),
        ...extractCallbackDataStrings(dmShop.reply_markup),
      ]);

      assertAllCallbacksWithin64Bytes([...groupCallbacks, ...dmCallbacks]);

      // Exercise every non-destructive group callback against the live bot and assert answerCallbackQuery is called
      for (const data of groupCallbacks) {
        if (data.startsWith('c:u:')) {
          continue; // Undo deletes the gift; tested last
        }
        h.clearCalls();
        await h.tapCallback(ALICE, GROUP_ID, 'supergroup', 5000, data);
        assert.ok(
          h.calls.some((c) => c.method === 'answerCallbackQuery'),
          `Group callback "${data}" was not handled (no answerCallbackQuery)`,
        );
      }

      // Exercise every non-destructive DM callback against the live bot
      for (const data of dmCallbacks) {
        if (data.startsWith('s:g:')) {
          continue; // Step 1 confirm tested below
        }
        h.clearCalls();
        await h.tapCallback(ALICE, PARTNER_A_ID, 'private', 5001, data);
        assert.ok(
          h.calls.some((c) => c.method === 'answerCallbackQuery'),
          `DM callback "${data}" was not handled (no answerCallbackQuery)`,
        );
      }

      // Exercise s:g: step 1 and s:gok: step 2
      h.clearCalls();
      await h.tapCallback(ALICE, PARTNER_A_ID, 'private', 5001, `s:g:${gift.id}`);
      const confirmEdit = getLastCall(h.calls, 'editMessageText');
      const confirmCallbacks = extractCallbackDataStrings(confirmEdit.payload.reply_markup);
      assertAllCallbacksWithin64Bytes(confirmCallbacks);
      assert.ok(confirmCallbacks.includes(`s:gok:${gift.id}`));

      // Finally test destructive c:u:<id>
      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', 5000, `c:u:${gift.id}`);
      assert.ok(h.calls.some((c) => c.method === 'answerCallbackQuery'));
      assert.equal(await h.repos.gifts.getGroupGiftById(gift.id), null);
    } finally {
      h.close();
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Webhook HTTP & Access Control (src/index.ts + middleware.ts)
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

      // GET /health -> 200 { ok: true }
      const healthRes = await handleFetch(
        new Request('https://giftbot.example/health', { method: 'GET' }),
        env,
        execCtx,
      );
      assert.equal(healthRes.status, 200);
      assert.deepEqual(await healthRes.json(), { ok: true });

      // Unknown routes -> 404
      const notFound1 = await handleFetch(
        new Request('https://giftbot.example/unknown', { method: 'GET' }),
        env,
        execCtx,
      );
      assert.equal(notFound1.status, 404);

      const notFound2 = await handleFetch(
        new Request('https://giftbot.example/webhook', { method: 'GET' }),
        env,
        execCtx,
      );
      assert.equal(notFound2.status, 404);

      // Missing X-Telegram-Bot-Api-Secret-Token -> 401 BEFORE JSON parsing (malformed body)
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

      // Wrong X-Telegram-Bot-Api-Secret-Token -> 401 BEFORE JSON parsing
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

      // Unauthorized user in group -> HTTP 200, zero Telegram API calls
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

      // Unauthorized user in DM -> HTTP 200, zero Telegram API calls
      const unauthDmUpdate: Update = {
        update_id: 2,
        message: {
          message_id: 11,
          date: Math.floor(Date.now() / 1000),
          chat: { id: STRANGER_ID, type: 'private', first_name: 'Mallory' },
          from: STRANGER,
          text: '/shop',
          entities: [{ type: 'bot_command', offset: 0, length: 5 }],
        },
      };
      const unauthDmRes = await handleFetch(
        new Request('https://giftbot.example/webhook', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET,
          },
          body: JSON.stringify(unauthDmUpdate),
        }),
        env,
        execCtx,
      );
      assert.equal(unauthDmRes.status, 200);
      assert.equal(outboundFetches.length, 0);
    } finally {
      globalThis.fetch = originalFetch;
      handle.close();
    }
  });

  it('auto-leaves unrelated groups on my_chat_member and migrates active_group_id on migrate_to_chat_id', async () => {
    const h = createHarness();
    try {
      // Authorized user in an unrelated group is silently ignored
      await h.sendGroupMessage(ALICE, '/list', { chatId: UNRELATED_GROUP_ID });
      assert.equal(h.calls.length, 0);

      // Bot added to an unrelated group -> immediately calls leaveChat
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

      // Seed a gift in the original group before migration
      h.clearCalls();
      await h.sendGroupMessage(ALICE, '/add Travel mug 300 MDL');
      assert.equal(h.calls.length, 1);
      assert.equal(h.calls[0].method, 'sendMessage');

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

      // Old group ID is now rejected silently
      await h.sendGroupMessage(ALICE, '/list', { chatId: GROUP_ID });
      assert.equal(h.calls.length, 0);

      // Subsequent messages in the migrated supergroup succeed (deletes /list cmd + posts panel)!
      await h.sendGroupMessage(ALICE, '/list', { chatId: MIGRATED_SUPERGROUP_ID });
      const migratedSend = getLastCall(h.calls, 'sendMessage');
      assert.equal(migratedSend.payload.chat_id, MIGRATED_SUPERGROUP_ID);
      assert.match(String(migratedSend.payload.text), /Travel mug/);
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
// 3. Onboarding & Deep Links (onboarding.ts)
// ---------------------------------------------------------------------------

describe('Onboarding, deep links & settings', () => {
  it('handles group /start, DM /start dm_chat_id pairing, item_<id> deep links, and /settings toggles', async () => {
    const h = createHarness();
    try {
      // Group /start shows [🔒 Start Private DM] URL button
      await h.sendGroupMessage(ALICE, '/start');
      const groupStartCall = getLastCall(h.calls, 'sendMessage');
      const urlBtns = extractUrlButtons(groupStartCall.payload.reply_markup);
      assert.ok(
        urlBtns.some(
          (b) =>
            b.text.includes('Start Private DM') &&
            b.url === `https://t.me/${BOT_INFO.username}?start=pair`,
        ),
      );

      // DM /start records dm_chat_id for Alice & Bob
      h.clearCalls();
      await h.sendDmMessage(ALICE, '/start pair');
      await h.sendDmMessage(BOB, '/start');
      assert.equal((await h.repos.settings.getUserById(PARTNER_A_ID))?.dm_chat_id, PARTNER_A_ID);
      assert.equal((await h.repos.settings.getUserById(PARTNER_B_ID))?.dm_chat_id, PARTNER_B_ID);

      // Seed Alice's gift (claimed by Bob with secret note) and Bob's gift
      const aliceGift = (
        await h.repos.gifts.createGroupGift({
          ownerType: 'user',
          ownerUserId: PARTNER_A_ID,
          addedByUserId: PARTNER_A_ID,
          title: 'Silk pajamas',
          priority: 1,
        })
      ).gift;
      await h.repos.claims.claimGift(PARTNER_B_ID, aliceGift.id);
      await h.repos.claims.setSecretNote(PARTNER_B_ID, aliceGift.id, 'TOP_SECRET_CLOSET_HIDING');

      const bobGift = (
        await h.repos.gifts.createGroupGift({
          ownerType: 'user',
          ownerUserId: PARTNER_B_ID,
          addedByUserId: PARTNER_B_ID,
          title: 'Mechanical keyboard',
          priority: 2,
        })
      ).gift;

      // DM /start item_<bobGift.id> as Alice -> opens DM Secret Detail Card
      h.clearCalls();
      await h.sendDmMessage(ALICE, `/start item_${bobGift.id}`);
      const bobCardMsg = getLastCall(h.calls, 'sendMessage');
      assert.match(String(bobCardMsg.payload.text), /Mechanical keyboard/);
      assert.match(String(bobCardMsg.payload.text), /Unclaimed/);
      const bobCardCbs = extractCallbackDataStrings(bobCardMsg.payload.reply_markup);
      assert.ok(bobCardCbs.includes(`s:c:${bobGift.id}`));
      assert.ok(bobCardCbs.includes(`s:p:${bobGift.id}`));

      // DM /start item_<aliceGift.id> as Alice -> spoiler-safe refusal, NEVER leaks claim or secret note
      h.clearCalls();
      await h.sendDmMessage(ALICE, `/start item_${aliceGift.id}`);
      const refusalMsg = getLastCall(h.calls, 'sendMessage');
      const refusalText = String(refusalMsg.payload.text);
      assert.match(refusalText, /not found, or it belongs to your own wishlist/i);
      assert.doesNotMatch(refusalText, /Claimed|TOP_SECRET_CLOSET_HIDING/i);

      // /settings toggles auto_capture_mode and photo_prompt in place
      h.clearCalls();
      await h.sendGroupMessage(ALICE, '/settings');
      const settingsMsg = getLastCall(h.calls, 'sendMessage');
      const settingsMsgId = 5050;
      const settingsCbs = extractCallbackDataStrings(settingsMsg.payload.reply_markup);
      assertAllCallbacksWithin64Bytes(settingsCbs);
      assert.ok(settingsCbs.includes('cfg:cap:auto'));
      assert.ok(settingsCbs.includes('cfg:pho:0'));

      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', settingsMsgId, 'cfg:cap:auto');
      assert.equal((await h.repos.settings.getGroupSettings())?.auto_capture_mode, 'auto');
      assert.ok(h.calls.some((c) => c.method === 'editMessageText'));

      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', settingsMsgId, 'cfg:pho:0');
      assert.equal((await h.repos.settings.getGroupSettings())?.photo_prompt, 0);
      assert.ok(h.calls.some((c) => c.method === 'editMessageText'));
    } finally {
      h.close();
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Capture & Auto-Prompting (capture.ts)
// ---------------------------------------------------------------------------

describe('Capture, auto-prompting, quick-save & album coalescing', () => {
  it('ignores casual group chat and handles URL prompt save & dismiss flows', async () => {
    const h = createHarness();
    try {
      // Casual group text -> 0 bot replies
      await h.sendGroupMessage(ALICE, 'Hey love, what should we cook tonight?');
      assert.equal(h.calls.length, 0);

      // Group message with URL in default `prompt` mode -> posts save prompt
      const urlMsgId = await h.sendGroupMessage(
        ALICE,
        'Look at this kettle https://shop.example/kettle?utm_source=ig&fbclid=xyz 890 MDL',
      );
      assert.equal(h.calls.length, 1);
      const promptCall = getLastCall(h.calls, 'sendMessage');
      assert.match(String(promptCall.payload.text), /Save this gift\?/);
      const promptBtns = extractInlineButtons(promptCall.payload.reply_markup);
      const promptCbs = extractCallbackDataStrings(promptCall.payload.reply_markup);
      assertAllCallbacksWithin64Bytes(promptCbs);
      assert.deepEqual(
        promptBtns.map((b) => b.text),
        ['👤 My List', '💑 Shared', '✖️ Dismiss'],
      );
      assert.deepEqual(promptCbs, [
        `cp:u:${urlMsgId}`,
        `cp:s:${urlMsgId}`,
        `cp:x:${urlMsgId}`,
      ]);

      // Tapping My List saves gift and edits prompt into Quick-Save card
      const promptBotMsgId = 5000;
      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', promptBotMsgId, `cp:u:${urlMsgId}`);
      const editCall = getLastCall(h.calls, 'editMessageText');
      assert.match(String(editCall.payload.text), /Look at this kettle/);
      assert.match(String(editCall.payload.text), /890 MDL/);
      const quickSaveCbs = extractCallbackDataStrings(editCall.payload.reply_markup);
      assert.ok(quickSaveCbs.some((cb) => cb.startsWith('c:p:')));
      assert.ok(quickSaveCbs.some((cb) => cb.startsWith('c:u:')));

      const listed = await h.repos.gifts.listGroupGifts();
      assert.equal(listed.total, 1);
      assert.equal(listed.items[0].normalized_url, 'https://shop.example/kettle');
      assert.equal(listed.items[0].price_minor, 89000);
      assert.equal(listed.items[0].owner_user_id, PARTNER_A_ID);

      // Second URL prompt -> tapping Dismiss deletes the prompt message
      h.clearCalls();
      const urlMsgId2 = await h.sendGroupMessage(
        BOB,
        'Just an article https://news.example/story',
      );
      assert.equal(h.calls.length, 1);
      h.clearCalls();
      await h.tapCallback(BOB, GROUP_ID, 'supergroup', 5001, `cp:x:${urlMsgId2}`);
      assert.ok(h.calls.some((c) => c.method === 'deleteMessage'));
      assert.ok(h.calls.some((c) => c.method === 'answerCallbackQuery'));
      assert.equal((await h.repos.gifts.listGroupGifts()).total, 1);
    } finally {
      h.close();
    }
  });

  it('supports /add (direct & reply-to), Quick-Save P1 + Shared + Undo', async () => {
    const h = createHarness();
    try {
      // Direct /add with title + URL + price
      await h.sendGroupMessage(
        ALICE,
        '/add Espresso tamper https://coffee.example/tamper?utm_medium=social 450 MDL',
      );
      const sentCard = getLastCall(h.calls, 'sendMessage');
      assert.match(String(sentCard.payload.text), /Espresso tamper/);
      assert.match(String(sentCard.payload.text), /450 MDL/);

      const giftsAfterAdd = await h.repos.gifts.listGroupGifts();
      assert.equal(giftsAfterAdd.total, 1);
      const giftId = giftsAfterAdd.items[0].id;
      assert.equal(giftsAfterAdd.items[0].normalized_url, 'https://coffee.example/tamper');

      // Quick-Save P1
      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', 5000, `c:p:${giftId}:1`);
      assert.equal((await h.repos.gifts.getGroupGiftById(giftId))?.priority, 1);
      assert.match(String(getLastCall(h.calls, 'editMessageText').payload.text), /P1/);

      // Quick-Save Shared toggle
      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', 5000, `c:o:${giftId}:s`);
      const sharedGift = await h.repos.gifts.getGroupGiftById(giftId);
      assert.equal(sharedGift?.owner_type, 'shared');
      assert.equal(sharedGift?.owner_user_id, null);

      // Quick-Save Undo deletes gift and deletes the Quick-Save card in group
      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', 5000, `c:u:${giftId}`);
      assert.equal(await h.repos.gifts.getGroupGiftById(giftId), null);
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === 5000),
      );
      assert.match(
        String(getLastCall(h.calls, 'answerCallbackQuery').payload.text),
        /Gift removed/i,
      );

      // Reply-to-message /add
      h.clearCalls();
      await h.sendGroupMessage(BOB, '/add', {
        replyToMessage: {
          message_id: 777,
          from: ALICE,
          text: 'Ceramic vase https://home.example/vase 320 MDL',
        },
      });
      const afterReplyAdd = await h.repos.gifts.listGroupGifts();
      assert.equal(afterReplyAdd.total, 1);
      assert.equal(afterReplyAdd.items[0].title, 'Ceramic vase');
      assert.equal(afterReplyAdd.items[0].price_minor, 32000);
      assert.equal(afterReplyAdd.items[0].url, 'https://home.example/vase');
    } finally {
      h.close();
    }
  });

  it('coalesces multi-photo media_group_id albums into 1 gift + 2 media rows without duplicate prompts or cards', async () => {
    const h = createHarness();
    try {
      // Case A: Prompt mode album coalescing (2 photos -> 1 prompt -> 1 gift + 2 media rows)
      const firstPhotoMsgId = await h.sendGroupPhoto(ALICE, 'album_p_1', {
        caption: 'Wool scarf 600 MDL',
        mediaGroupId: 'mg_prompt_1',
      });
      assert.equal(h.calls.length, 1);
      assert.equal(h.calls[0].method, 'sendMessage');

      await h.sendGroupPhoto(ALICE, 'album_p_2', {
        mediaGroupId: 'mg_prompt_1',
      });
      // Still only 1 prompt message sent!
      assert.equal(h.calls.filter((c) => c.method === 'sendMessage').length, 1);

      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', 5000, `cp:u:${firstPhotoMsgId}`);
      const promptGifts = await h.repos.gifts.listGroupGifts();
      assert.equal(promptGifts.total, 1);
      assert.equal(promptGifts.items[0].title, 'Wool scarf');
      assert.equal(promptGifts.items[0].media.length, 2);

      // Case B: Auto mode album coalescing (2 photos -> 1 Quick-Save card, refreshed in place, 2 media rows)
      await h.repos.settings.updateGroupSettings({ autoCaptureMode: 'auto' });
      h.clearCalls();
      await h.sendGroupPhoto(BOB, 'album_a_1', {
        mediaGroupId: 'mg_auto_1',
      });
      await h.sendGroupPhoto(BOB, 'album_a_2', {
        caption: 'Leather wallet 950 MDL',
        mediaGroupId: 'mg_auto_1',
      });
      assert.equal(h.calls.filter((c) => c.method === 'sendMessage').length, 1);
      const editAfterAlbum = getLastCall(h.calls, 'editMessageText');
      assert.match(String(editAfterAlbum.payload.text), /Leather wallet/);
      assert.match(String(editAfterAlbum.payload.text), /2 attachments/);

      const allGiftsAfterAuto = await h.repos.gifts.listGroupGifts({ owner: PARTNER_B_ID });
      assert.equal(allGiftsAfterAuto.total, 1);
      assert.equal(allGiftsAfterAuto.items[0].media.length, 2);

      // Case C: Default `prompt` mode with `#gift` caption on Photo 1 -> Photo 2 must coalesce, NOT post a duplicate prompt!
      await h.repos.settings.updateGroupSettings({ autoCaptureMode: 'prompt' });
      h.clearCalls();
      await h.sendGroupPhoto(ALICE, 'album_tag_1', {
        caption: 'Winter boots #gift',
        mediaGroupId: 'mg_tag_1',
      });
      await h.sendGroupPhoto(ALICE, 'album_tag_2', {
        mediaGroupId: 'mg_tag_1',
      });
      assert.equal(
        h.calls.filter((c) => c.method === 'sendMessage').length,
        1,
        'Sibling photo of a #gift album must not trigger a duplicate prompt or card',
      );
      const taggedGift = (await h.repos.gifts.listGroupGifts({ pageSize: 10 })).items.find(
        (g) => g.title === 'Winter boots',
      );
      assert.ok(taggedGift, 'Expected Winter boots gift to exist');
      assert.equal(taggedGift.media.length, 2);

      // Case D: `/add` caption album when auto_capture_mode === 'off' still coalesces sibling photo
      await h.repos.settings.updateGroupSettings({ autoCaptureMode: 'off' });
      h.clearCalls();
      await h.sendGroupPhoto(ALICE, 'album_add_1', {
        caption: '/add Silk scarf 350 MDL',
        mediaGroupId: 'mg_add_off_1',
      });
      await h.sendGroupPhoto(ALICE, 'album_add_2', {
        mediaGroupId: 'mg_add_off_1',
      });
      assert.equal(
        h.calls.filter((c) => c.method === 'sendMessage').length,
        1,
        'Sibling photo of a /add album must not trigger a duplicate card or prompt',
      );
      const addedAlbumGift = (await h.repos.gifts.listGroupGifts({ pageSize: 10 })).items.find(
        (g) => g.title === 'Silk scarf',
      );
      assert.ok(addedAlbumGift, 'Expected Silk scarf gift to exist');
      assert.equal(addedAlbumGift.media.length, 2);
    } finally {
      h.close();
    }
  });
});

// ---------------------------------------------------------------------------
// 5. Browse, Edit, Shortcuts, Delete (browse.ts)
// ---------------------------------------------------------------------------

describe('Browse, ForceReply edits, reply shortcuts & 2-step delete', () => {
  it('lists sorted by priority ASC, created_at DESC with 5/page pagination and in-place filter callbacks', async () => {
    const h = createHarness();
    try {
      await h.sendDmMessage(ALICE, '/start');
      await h.sendDmMessage(BOB, '/start');

      // Insert 7 active gifts with distinct priorities and explicit timestamps
      const specs = [
        { title: 'P4 Someday', priority: 4 as const, ownerType: 'user' as const, ownerId: PARTNER_A_ID, createdAt: '2026-01-01 10:00:00' },
        { title: 'P2 Older', priority: 2 as const, ownerType: 'user' as const, ownerId: PARTNER_B_ID, createdAt: '2026-01-01 11:00:00' },
        { title: 'P1 Older', priority: 1 as const, ownerType: 'shared' as const, ownerId: null, createdAt: '2026-01-01 12:00:00' },
        { title: 'P1 Newer', priority: 1 as const, ownerType: 'user' as const, ownerId: PARTNER_A_ID, createdAt: '2026-01-02 12:00:00' },
        { title: 'P2 Newer', priority: 2 as const, ownerType: 'shared' as const, ownerId: null, createdAt: '2026-01-02 13:00:00' },
        { title: 'P3 Mid', priority: 3 as const, ownerType: 'user' as const, ownerId: PARTNER_B_ID, createdAt: '2026-01-02 14:00:00' },
        { title: 'P3 Newest', priority: 3 as const, ownerType: 'user' as const, ownerId: PARTNER_A_ID, createdAt: '2026-01-03 14:00:00' },
      ];

      for (const s of specs) {
        const { gift } = await h.repos.gifts.createGroupGift({
          ownerType: s.ownerType,
          ownerUserId: s.ownerId,
          addedByUserId: PARTNER_A_ID,
          title: s.title,
          priority: s.priority,
        });
        h.handle.sqlite
          .prepare('UPDATE gifts SET created_at = ? WHERE id = ?')
          .run(s.createdAt, gift.id);
      }

      h.clearCalls();
      await h.sendGroupMessage(ALICE, '/list');
      const page1Call = getLastCall(h.calls, 'sendMessage');
      const page1Text = String(page1Call.payload.text);
      assert.match(page1Text, /Page 1\/2 \(7 active\)/);

      // Verify exact order on Page 1: P1 Newer, P1 Older, P2 Newer, P2 Older, P3 Newest
      const idx1 = page1Text.indexOf('P1 Newer');
      const idx2 = page1Text.indexOf('P1 Older');
      const idx3 = page1Text.indexOf('P2 Newer');
      const idx4 = page1Text.indexOf('P2 Older');
      const idx5 = page1Text.indexOf('P3 Newest');
      assert.ok(idx1 > 0 && idx1 < idx2 && idx2 < idx3 && idx3 < idx4 && idx4 < idx5);
      assert.equal(page1Text.includes('P4 Someday'), false);

      // Tap Next ▶️ callback -> edits in place to Page 2
      const nextBtn = extractInlineButtons(page1Call.payload.reply_markup).find(
        (b): b is InlineKeyboardButton.CallbackButton => 'callback_data' in b && b.text.includes('Next'),
      );
      assert.ok(nextBtn, 'Expected Next button on page 1');

      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', 5000, nextBtn.callback_data);
      const page2Edit = getLastCall(h.calls, 'editMessageText');
      const page2Text = String(page2Edit.payload.text);
      assert.match(page2Text, /Page 2\/2 \(7 active\)/);
      assert.match(page2Text, /P3 Mid/);
      assert.match(page2Text, /P4 Someday/);

      // Tap Shared filter tab -> edits in place to only the 2 shared gifts
      const sharedBtn = extractInlineButtons(page2Edit.payload.reply_markup).find(
        (b): b is InlineKeyboardButton.CallbackButton => 'callback_data' in b && b.text.includes('Shared'),
      );
      assert.ok(sharedBtn, 'Expected Shared filter button');

      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', 5000, sharedBtn.callback_data);
      const sharedEdit = getLastCall(h.calls, 'editMessageText');
      const sharedText = String(sharedEdit.payload.text);
      assert.match(sharedText, /Page 1\/1 \(2 active\)/);
      assert.match(sharedText, /P1 Older/);
      assert.match(sharedText, /P2 Newer/);
      assert.equal(sharedText.includes('P1 Newer'), false);
    } finally {
      h.close();
    }
  });

  it('enforces selective ForceReply edits, /cancel, reply /p1 & /price shortcuts, and 2-step delete', async () => {
    const h = createHarness();
    try {
      // Create a gift via /add so a bot_card message is recorded at msgId 5000
      await h.sendGroupMessage(ALICE, '/add Desk lamp 400 MDL');
      const gift = (await h.repos.gifts.listGroupGifts()).items[0];
      const botCard = await h.repos.gifts.findBotCardMessage(gift.id, GROUP_ID);
      assert.ok(botCard, 'Expected bot_card message to be recorded');
      const cardMsgId = botCard.message_id;

      // Open Edit menu -> Title field ForceReply edit
      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', cardMsgId, `g:e:${gift.id}`);
      const editMenuCbs = extractCallbackDataStrings(
        getLastCall(h.calls, 'editMessageText').payload.reply_markup,
      );
      assertAllCallbacksWithin64Bytes(editMenuCbs);
      assert.ok(editMenuCbs.includes(`g:ef:${gift.id}:title`));

      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', cardMsgId, `g:ef:${gift.id}:title`);
      const promptSend = getLastCall(h.calls, 'sendMessage');
      const replyMarkup = promptSend.payload.reply_markup as {
        force_reply?: boolean;
        selective?: boolean;
      };
      assert.equal(replyMarkup.force_reply, true);
      assert.equal(replyMarkup.selective, true);

      const session = await h.repos.sessions.get<{ promptMessageId: number }>(
        `edit:${GROUP_ID}:${PARTNER_A_ID}`,
      );
      assert.ok(session, 'Expected active edit session');
      const promptMsgId = session.promptMessageId;

      // Casual group message from the SAME user (not replying to promptMessageId) must NOT overwrite gift
      h.clearCalls();
      await h.sendGroupMessage(ALICE, 'Wait, let me check the model name first');
      assert.equal(h.calls.length, 0);
      assert.equal((await h.repos.gifts.getGroupGiftById(gift.id))?.title, 'Desk lamp');

      // Replying to promptMessageId updates title, deletes prompt + user reply, edits card in place with zero confirmation reply
      h.clearCalls();
      const editReplyMsgId = await h.sendGroupMessage(ALICE, 'LED Architect Lamp', {
        replyToMessage: { message_id: promptMsgId, from: BOT_INFO },
      });
      assert.equal((await h.repos.gifts.getGroupGiftById(gift.id))?.title, 'LED Architect Lamp');
      const cardEdit = getLastCall(h.calls, 'editMessageText');
      assert.equal(cardEdit.payload.message_id, cardMsgId);
      assert.match(String(cardEdit.payload.text), /LED Architect Lamp/);
      assert.equal(
        h.calls.filter((c) => c.method === 'sendMessage').length,
        0,
        'Group ForceReply edit must not leave a confirmation message',
      );
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === promptMsgId),
      );
      assert.ok(
        h.calls.some(
          (c) => c.method === 'deleteMessage' && c.payload.message_id === editReplyMsgId,
        ),
      );

      // Start notes edit, then /cancel cleanly (deletes prompt + /cancel cmd, no extra message)
      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', cardMsgId, `g:ef:${gift.id}:notes`);
      const noteSession = await h.repos.sessions.get<{ promptMessageId: number }>(
        `edit:${GROUP_ID}:${PARTNER_A_ID}`,
      );
      assert.ok(noteSession);

      h.clearCalls();
      const cancelMsgId = await h.sendGroupMessage(ALICE, '/cancel');
      assert.equal(await h.repos.sessions.get(`edit:${GROUP_ID}:${PARTNER_A_ID}`), null);
      assert.equal(h.calls.filter((c) => c.method === 'sendMessage').length, 0);
      assert.ok(
        h.calls.some(
          (c) =>
            c.method === 'deleteMessage' &&
            c.payload.message_id === noteSession.promptMessageId,
        ),
      );
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === cancelMsgId),
      );

      // Replying to cancelled promptMessageId does NOT overwrite notes
      h.clearCalls();
      await h.sendGroupMessage(ALICE, 'Should not save', {
        replyToMessage: { message_id: noteSession.promptMessageId, from: BOT_INFO },
      });
      assert.equal((await h.repos.gifts.getGroupGiftById(gift.id))?.notes, null);

      // Reply /p1 to bot gift card -> deletes command, updates priority in place, reacts 👍, zero confirmation reply
      h.clearCalls();
      const p1MsgId = await h.sendGroupMessage(ALICE, '/p1', {
        replyToMessage: { message_id: cardMsgId, from: BOT_INFO },
      });
      assert.equal((await h.repos.gifts.getGroupGiftById(gift.id))?.priority, 1);
      const p1Edit = getLastCall(h.calls, 'editMessageText');
      assert.equal(p1Edit.payload.message_id, cardMsgId);
      assert.match(String(p1Edit.payload.text), /P1/);
      assert.equal(h.calls.filter((c) => c.method === 'sendMessage').length, 0);
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === p1MsgId),
      );
      const p1Reaction = getLastCall(h.calls, 'setMessageReaction');
      assert.equal(p1Reaction.payload.message_id, cardMsgId);
      assert.deepEqual(p1Reaction.payload.reaction, [{ type: 'emoji', emoji: '👍' }]);

      // Reply /price 750 MDL to bot gift card -> deletes command, updates price in place, reacts 👍, zero confirmation reply
      h.clearCalls();
      const priceMsgId = await h.sendGroupMessage(ALICE, '/price 750 MDL', {
        replyToMessage: { message_id: cardMsgId, from: BOT_INFO },
      });
      const afterPrice = await h.repos.gifts.getGroupGiftById(gift.id);
      assert.equal(afterPrice?.price_minor, 75000);
      assert.equal(afterPrice?.currency, 'MDL');
      const priceEdit = getLastCall(h.calls, 'editMessageText');
      assert.equal(priceEdit.payload.message_id, cardMsgId);
      assert.match(String(priceEdit.payload.text), /750 MDL/);
      assert.equal(h.calls.filter((c) => c.method === 'sendMessage').length, 0);
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === priceMsgId),
      );
      const priceReaction = getLastCall(h.calls, 'setMessageReaction');
      assert.equal(priceReaction.payload.message_id, cardMsgId);
      assert.deepEqual(priceReaction.payload.reaction, [{ type: 'emoji', emoji: '👍' }]);

      // 2-step delete: step 1 asks confirmation, step 2 removes gift
      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', cardMsgId, `g:del:${gift.id}`);
      assert.ok((await h.repos.gifts.getGroupGiftById(gift.id)) !== null);
      const delConfirmEdit = getLastCall(h.calls, 'editMessageText');
      const delCbs = extractCallbackDataStrings(delConfirmEdit.payload.reply_markup);
      assertAllCallbacksWithin64Bytes(delCbs);
      assert.ok(delCbs.includes(`g:delok:${gift.id}`));

      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', cardMsgId, `g:delok:${gift.id}`);
      assert.equal(await h.repos.gifts.getGroupGiftById(gift.id), null);
      assert.match(String(getLastCall(h.calls, 'editMessageText').payload.text), /deleted/i);
    } finally {
      h.close();
    }
  });
});

// ---------------------------------------------------------------------------
// 6. Spoiler-Free DM Secret Flow (secret.ts)
// ---------------------------------------------------------------------------

describe('Spoiler-free DM secret flow & group guardrails', () => {
  it('blocks /secret, /claimed, /shop in group, deletes message, never echoes args, and warns explicitly if delete fails', async () => {
    const h = createHarness();
    try {
      const secretArg = 'DiamondRingHiddenInSuitcase';

      // /secret in group when deleteMessage succeeds
      await h.sendGroupMessage(ALICE, `/secret ${secretArg}`);
      assert.ok(h.calls.some((c) => c.method === 'deleteMessage'));
      const reply1 = getLastCall(h.calls, 'sendMessage');
      const text1 = String(reply1.payload.text);
      assert.doesNotMatch(text1, /DiamondRingHiddenInSuitcase/);
      assert.match(text1, /private DM/i);
      assert.ok(
        extractUrlButtons(reply1.payload.reply_markup).some(
          (b) => b.url === `https://t.me/${BOT_INFO.username}?start=shop`,
        ),
      );

      // /claimed in group when deleteMessage succeeds
      h.clearCalls();
      await h.sendGroupMessage(BOB, `/claimed ${secretArg}`);
      assert.ok(h.calls.some((c) => c.method === 'deleteMessage'));
      assert.doesNotMatch(
        String(getLastCall(h.calls, 'sendMessage').payload.text),
        /DiamondRingHiddenInSuitcase/,
      );

      // /shop in group when deleteMessage fails with Telegram permission GrammyError -> explicit non-silent warning + DM link
      h.clearCalls();
      h.failNextMethod(
        'deleteMessage',
        400,
        "Bad Request: message can't be deleted for everyone",
      );
      await h.sendGroupMessage(ALICE, `/shop ${secretArg}`);
      assert.ok(h.calls.some((c) => c.method === 'deleteMessage'));
      const warnReply = getLastCall(h.calls, 'sendMessage');
      const warnText = String(warnReply.payload.text);
      assert.doesNotMatch(warnText, /DiamondRingHiddenInSuitcase/);
      assert.match(warnText, /delete your message above manually/i);
      assert.match(warnText, /Delete Messages permission/i);
      assert.ok(
        extractUrlButtons(warnReply.payload.reply_markup).some(
          (b) => b.url === `https://t.me/${BOT_INFO.username}?start=shop`,
        ),
      );
    } finally {
      h.close();
    }
  });

  it('enforces DM /shop spoiler isolation, claim -> purchased -> ForceReply secret note -> /claimed -> shared lock -> mark given without leaking secret_note', async () => {
    const h = createHarness();
    try {
      await h.sendDmMessage(ALICE, '/start');
      await h.sendDmMessage(BOB, '/start');

      const aliceGift = (
        await h.repos.gifts.createGroupGift({
          ownerType: 'user',
          ownerUserId: PARTNER_A_ID,
          addedByUserId: PARTNER_A_ID,
          title: 'Alice Yoga Mat',
          priority: 1,
        })
      ).gift;

      const bobGift = (
        await h.repos.gifts.createGroupGift({
          ownerType: 'user',
          ownerUserId: PARTNER_B_ID,
          addedByUserId: PARTNER_B_ID,
          title: 'Bob Espresso Grinder',
          priority: 1,
          priceMinor: 120000,
          currency: 'MDL',
        })
      ).gift;

      const sharedGift = (
        await h.repos.gifts.createGroupGift({
          ownerType: 'shared',
          ownerUserId: null,
          addedByUserId: PARTNER_A_ID,
          title: 'Shared Waffle Maker',
          priority: 2,
        })
      ).gift;

      // DM /shop as Alice: sees Bob's gift + Shared gift, NEVER Alice's own gift
      h.clearCalls();
      await h.sendDmMessage(ALICE, '/shop');
      const shopCall = getLastCall(h.calls, 'sendMessage');
      const shopText = String(shopCall.payload.text);
      assert.match(shopText, /Bob Espresso Grinder/);
      assert.match(shopText, /Shared Waffle Maker/);
      assert.equal(shopText.includes('Alice Yoga Mat'), false);

      // Open Bob's gift detail in DM -> Claim -> Mark Purchased -> ForceReply Secret Note
      const dmCardMsgId = 6000;
      h.clearCalls();
      await h.tapCallback(ALICE, PARTNER_A_ID, 'private', dmCardMsgId, `s:v:${bobGift.id}`);
      assert.match(String(getLastCall(h.calls, 'editMessageText').payload.text), /Unclaimed/);

      h.clearCalls();
      await h.tapCallback(ALICE, PARTNER_A_ID, 'private', dmCardMsgId, `s:c:${bobGift.id}`);
      assert.match(
        String(getLastCall(h.calls, 'editMessageText').payload.text),
        /Claimed by you/,
      );

      h.clearCalls();
      await h.tapCallback(ALICE, PARTNER_A_ID, 'private', dmCardMsgId, `s:p:${bobGift.id}`);
      assert.match(
        String(getLastCall(h.calls, 'editMessageText').payload.text),
        /Purchased by you/,
      );

      // Trigger Secret Note ForceReply
      h.clearCalls();
      await h.tapCallback(ALICE, PARTNER_A_ID, 'private', dmCardMsgId, `s:n:${bobGift.id}`);
      const notePromptSend = getLastCall(h.calls, 'sendMessage');
      const noteMarkup = notePromptSend.payload.reply_markup as {
        force_reply?: boolean;
        selective?: boolean;
      };
      assert.equal(noteMarkup.force_reply, true);
      assert.equal(noteMarkup.selective, true);

      const noteSession = await h.repos.sessions.get<{ promptMessageId: number }>(
        `edit:${PARTNER_A_ID}:${PARTNER_A_ID}`,
      );
      assert.ok(noteSession, 'Expected active secret_note session');

      // Casual DM text (not replying to prompt) must not overwrite secret note
      h.clearCalls();
      await h.sendDmMessage(ALICE, 'random note not replying');
      assert.equal(
        (await h.repos.claims.getDmGiftById(PARTNER_A_ID, bobGift.id))?.claim?.secret_note,
        null,
      );

      // Reply to ForceReply prompt with private buyer note
      const secretBuyerNote = 'Hidden in hall closet, paid 1050 MDL with promo code';
      h.clearCalls();
      await h.sendDmMessage(ALICE, secretBuyerNote, {
        replyToMessage: { message_id: noteSession.promptMessageId, from: BOT_INFO },
      });
      const cardAfterNote = getLastCall(h.calls, 'editMessageText');
      assert.match(String(cardAfterNote.payload.text), /Hidden in hall closet/);

      // /claimed as Alice lists Bob's gift with the secret note preview
      h.clearCalls();
      await h.sendDmMessage(ALICE, '/claimed');
      const claimedText = String(getLastCall(h.calls, 'sendMessage').payload.text);
      assert.match(claimedText, /Bob Espresso Grinder/);
      assert.match(claimedText, /Purchased/);
      assert.match(claimedText, /Hidden in hall closet/);

      // Group detail view of Bob's gift MUST NEVER leak claim state or secret_note
      h.clearCalls();
      await h.tapCallback(BOB, GROUP_ID, 'supergroup', 5100, `g:v:${bobGift.id}`);
      const groupCardText = String(getLastCall(h.calls, 'editMessageText').payload.text);
      assert.match(groupCardText, /Bob Espresso Grinder/);
      assert.doesNotMatch(groupCardText, /Claimed|Purchased|Hidden in hall closet/i);

      // Alice claims the Shared gift & adds a secret note; Bob CANNOT claim it or read her secret note
      await h.tapCallback(ALICE, PARTNER_A_ID, 'private', dmCardMsgId, `s:c:${sharedGift.id}`);
      await h.repos.claims.setSecretNote(PARTNER_A_ID, sharedGift.id, 'ALICE_PRIVATE_SHARED_NOTE');

      h.clearCalls();
      await h.tapCallback(BOB, PARTNER_B_ID, 'private', 6100, `s:v:${sharedGift.id}`);
      const bobSharedText = String(getLastCall(h.calls, 'editMessageText').payload.text);
      assert.match(bobSharedText, /Claimed by Alice/);
      assert.doesNotMatch(bobSharedText, /ALICE_PRIVATE_SHARED_NOTE/);

      h.clearCalls();
      await h.tapCallback(BOB, PARTNER_B_ID, 'private', 6100, `s:c:${sharedGift.id}`);
      const bobBlockedCb = getLastCall(h.calls, 'answerCallbackQuery');
      assert.equal(bobBlockedCb.payload.show_alert, true);
      assert.match(String(bobBlockedCb.payload.text), /Already claimed by your partner/i);

      // Also verify Bob cannot claim Alice's own gift if Alice tries to claim her own gift
      h.clearCalls();
      await h.tapCallback(ALICE, PARTNER_A_ID, 'private', dmCardMsgId, `s:c:${aliceGift.id}`);
      const selfClaimAlert = getLastCall(h.calls, 'answerCallbackQuery');
      assert.equal(selfClaimAlert.payload.show_alert, true);
      assert.match(String(selfClaimAlert.payload.text), /forbidden/i);

      // Mark Given (2-step) on Bob's gift: archives gift cleanly and NEVER copies secret_note into reaction_note
      h.clearCalls();
      await h.tapCallback(ALICE, PARTNER_A_ID, 'private', dmCardMsgId, `s:g:${bobGift.id}`);
      assert.match(
        String(getLastCall(h.calls, 'editMessageText').payload.text),
        /Confirm marking this gift as given/i,
      );

      h.clearCalls();
      await h.tapCallback(ALICE, PARTNER_A_ID, 'private', dmCardMsgId, `s:gok:${bobGift.id}`);
      assert.match(
        String(getLastCall(h.calls, 'editMessageText').payload.text),
        /Marked as given/i,
      );

      const archivedGroupGift = await h.repos.gifts.getGroupGiftById(bobGift.id);
      assert.equal(archivedGroupGift?.status, 'gifted');
      assert.equal(archivedGroupGift?.gifted_by_user_id, PARTNER_A_ID);
      assert.equal(archivedGroupGift?.reaction_note, null);

      // No longer appears in Alice's /claimed list
      h.clearCalls();
      await h.sendDmMessage(ALICE, '/claimed');
      const claimedAfterGiven = String(getLastCall(h.calls, 'sendMessage').payload.text);
      assert.equal(claimedAfterGiven.includes('Bob Espresso Grinder'), false);
    } finally {
      h.close();
    }
  });
});

// ---------------------------------------------------------------------------
// 7. Static Spoiler Isolation Audit
// ---------------------------------------------------------------------------

describe('Static spoiler isolation audit', () => {
  it('confirms 0 references to gift_claims or repos.claims in gifts.ts, capture.ts, and browse.ts', () => {
    const restrictedFiles = [
      new URL('../src/db/gifts.ts', import.meta.url),
      new URL('../src/bot/handlers/capture.ts', import.meta.url),
      new URL('../src/bot/handlers/browse.ts', import.meta.url),
    ];

    for (const fileUrl of restrictedFiles) {
      const content = readFileSync(fileUrl, 'utf8');
      assert.equal(
        /\bgift_claims\b|\bclaims\b/.test(content),
        false,
        `File ${fileUrl.pathname} must have 0 references to gift_claims or claims`,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// 8. Anti-Flood Group Cleanup (Solutions 1 + 2 + 3)
// ---------------------------------------------------------------------------

describe('Anti-flood group cleanup (Solutions 1 + 2 + 3)', () => {
  it('replaces single-window group panels on repeated /list and clears active_panel_message_id on ui:close', async () => {
    const h = createHarness();
    try {
      // First /list deletes command message and records active_panel_message_id = 5000
      const listCmd1 = await h.sendGroupMessage(ALICE, '/list');
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === listCmd1),
      );
      const settings1 = await h.repos.settings.getGroupSettings();
      assert.equal(settings1?.active_panel_message_id, 5000);

      // Second /list deletes command message AND deletes previous panel (5000), tracking 5001
      h.clearCalls();
      const listCmd2 = await h.sendGroupMessage(BOB, '/list');
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === listCmd2),
      );
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === 5000),
      );
      const settings2 = await h.repos.settings.getGroupSettings();
      assert.equal(settings2?.active_panel_message_id, 5001);

      // Tapping [✖️ Close] (ui:close) deletes panel 5001 and clears active_panel_message_id
      h.clearCalls();
      await h.tapCallback(BOB, GROUP_ID, 'supergroup', 5001, 'ui:close');
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === 5001),
      );
      assert.ok(h.calls.some((c) => c.method === 'answerCallbackQuery'));
      const settings3 = await h.repos.settings.getGroupSettings();
      assert.equal(settings3?.active_panel_message_id, null);
    } finally {
      h.close();
    }
  });

  it('deletes Quick-Save card on Done (c:ok:) with 🎉 reaction on source_message_id, and deletes card on Undo (c:u:)', async () => {
    const h = createHarness();
    try {
      const srcMsgId = await h.sendGroupMessage(ALICE, '/add Ceramic teapot 550 MDL');
      const gift = (await h.repos.gifts.listGroupGifts()).items[0];
      assert.equal(gift.source_message_id, srcMsgId);
      const botCard = await h.repos.gifts.findBotCardMessage(gift.id, GROUP_ID);
      assert.ok(botCard);

      // Quick-Save Done in group deletes card, answers "✅ Saved!", and reacts 🎉 on source_message_id
      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', botCard.message_id, `c:ok:${gift.id}`);
      assert.ok(
        h.calls.some(
          (c) => c.method === 'deleteMessage' && c.payload.message_id === botCard.message_id,
        ),
      );
      const reactionCall = getLastCall(h.calls, 'setMessageReaction');
      assert.equal(reactionCall.payload.chat_id, GROUP_ID);
      assert.equal(reactionCall.payload.message_id, srcMsgId);
      assert.deepEqual(reactionCall.payload.reaction, [{ type: 'emoji', emoji: '🎉' }]);
      assert.equal(getLastCall(h.calls, 'answerCallbackQuery').payload.text, '✅ Saved!');

      // Quick-Save Undo in group deletes gift and deletes card
      h.clearCalls();
      await h.sendGroupMessage(BOB, '/add Temporary item 100 MDL');
      const gift2 = (await h.repos.gifts.listGroupGifts()).items.find(
        (g) => g.title === 'Temporary item',
      );
      assert.ok(gift2);
      const botCard2 = await h.repos.gifts.findBotCardMessage(gift2.id, GROUP_ID);
      assert.ok(botCard2);

      h.clearCalls();
      await h.tapCallback(BOB, GROUP_ID, 'supergroup', botCard2.message_id, `c:u:${gift2.id}`);
      assert.equal(await h.repos.gifts.getGroupGiftById(gift2.id), null);
      assert.ok(
        h.calls.some(
          (c) => c.method === 'deleteMessage' && c.payload.message_id === botCard2.message_id,
        ),
      );
      assert.equal(getLastCall(h.calls, 'answerCallbackQuery').payload.text, '🗑️ Gift removed.');
    } finally {
      h.close();
    }
  });

  it('schedules ephemeral_messages for capture prompts, cancels on cp:u/cp:x, and sweeps expired rows on group updates and scheduled() cron', async () => {
    const h = createHarness();
    try {
      // Prompt 1 -> scheduled in ephemeral_messages, then cancelled on cp:u
      const urlMsg1 = await h.sendGroupMessage(ALICE, 'Check https://shop.example/item-1');
      const count1 = h.handle.sqlite
        .prepare('SELECT COUNT(*) as c FROM ephemeral_messages WHERE chat_id = ? AND message_id = ?')
        .get(GROUP_ID, 5000) as { c: number };
      assert.equal(count1.c, 1);

      h.clearCalls();
      await h.tapCallback(ALICE, GROUP_ID, 'supergroup', 5000, `cp:u:${urlMsg1}`);
      const count1After = h.handle.sqlite
        .prepare('SELECT COUNT(*) as c FROM ephemeral_messages WHERE chat_id = ? AND message_id = ?')
        .get(GROUP_ID, 5000) as { c: number };
      assert.equal(count1After.c, 0);

      // Prompt 2 -> scheduled, then cancelled on cp:x
      h.clearCalls();
      const urlMsg2 = await h.sendGroupMessage(BOB, 'Check https://shop.example/item-2');
      const count2 = h.handle.sqlite
        .prepare('SELECT COUNT(*) as c FROM ephemeral_messages WHERE chat_id = ? AND message_id = ?')
        .get(GROUP_ID, 5001) as { c: number };
      assert.equal(count2.c, 1);

      h.clearCalls();
      await h.tapCallback(BOB, GROUP_ID, 'supergroup', 5001, `cp:x:${urlMsg2}`);
      const count2After = h.handle.sqlite
        .prepare('SELECT COUNT(*) as c FROM ephemeral_messages WHERE chat_id = ? AND message_id = ?')
        .get(GROUP_ID, 5001) as { c: number };
      assert.equal(count2After.c, 0);

      // Prompt 3 -> ignored and expired -> swept lazily on next group update
      h.clearCalls();
      await h.sendGroupMessage(ALICE, 'Check https://shop.example/item-3');
      h.handle.sqlite
        .prepare("UPDATE ephemeral_messages SET delete_after = datetime('now', '-5 minutes') WHERE message_id = ?")
        .run(5002);

      h.clearCalls();
      await h.sendGroupMessage(BOB, 'Just chatting in group');
      assert.ok(
        h.calls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === 5002),
        'Expired prompt must be deleted lazily on next group update',
      );
      assert.equal((await h.repos.ephemeral.listExpired()).length, 0);

      // Prompt 4 -> ignored and expired -> swept by scheduled() cron handler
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
        h.calls.some(
          (c) =>
            c.method === 'deleteMessage' &&
            c.payload.chat_id === GROUP_ID &&
            c.payload.message_id === 5099,
        ),
        'scheduled() cron must delete expired ephemeral messages',
      );
      assert.equal((await h.repos.ephemeral.listExpired()).length, 0);
    } finally {
      h.close();
    }
  });
});
