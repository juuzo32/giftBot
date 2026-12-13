import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import type { BotFullInfo } from 'grammy/types';
import { verifyInitData } from '../src/api/auth.ts';
import { createRepositories } from '../src/db/client.ts';
import { handleFetch } from '../src/index.ts';
import type { AppConfig, Env } from '../src/types.ts';
import { createTestDb } from './helpers/d1-mock.ts';

const GROUP_ID = -1001111222333;
const PARTNER_A_ID = 1001;
const PARTNER_B_ID = 2002;
const STRANGER_ID = 9999;
const BOT_TOKEN = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ123456';
const WEBHOOK_SECRET = 'test_webhook_secret_token_12345';
const FIXED_NOW_MS = 1_760_000_000_000;
const FIXED_AUTH_DATE = Math.floor(FIXED_NOW_MS / 1000) - 30;

const BOT_INFO: BotFullInfo = {
  id: 777000,
  is_bot: true,
  first_name: 'CoupleGiftBot',
  username: 'couple_gift_test_bot',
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

const TEST_CONFIG: AppConfig = {
  telegramBotToken: BOT_TOKEN,
  webhookSecretToken: WEBHOOK_SECRET,
  allowedGroupId: GROUP_ID,
  allowedUserIds: [PARTNER_A_ID, PARTNER_B_ID],
  botInfo: BOT_INFO,
  defaultCurrency: 'MDL',
  defaultTimezone: 'Europe/Chisinau',
  miniAppUrl: 'https://giftbot.example/app',
  miniAppShortName: 'app',
};

function makeEnv(
  db: D1Database,
  assets?: Fetcher,
): Env {
  return {
    DB: db,
    ASSETS: assets,
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    WEBHOOK_SECRET_TOKEN: WEBHOOK_SECRET,
    ALLOWED_GROUP_ID: String(GROUP_ID),
    ALLOWED_USER_IDS: `${PARTNER_A_ID},${PARTNER_B_ID}`,
    BOT_INFO_JSON: JSON.stringify(BOT_INFO),
    DEFAULT_CURRENCY: 'MDL',
    DEFAULT_TIMEZONE: 'Europe/Chisinau',
    MINI_APP_URL: 'https://giftbot.example/app',
    MINI_APP_SHORT_NAME: 'app',
  };
}

function buildSignedInitData(
  user: { id: number; first_name: string; username?: string },
  extra: Record<string, string> = {},
  authDate = FIXED_AUTH_DATE,
  botToken = BOT_TOKEN,
): string {
  const params = new URLSearchParams();
  params.set('auth_date', String(authDate));
  params.set('user', JSON.stringify(user));
  for (const [k, v] of Object.entries(extra)) {
    params.set(k, v);
  }

  const entries = [...params.entries()].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  );
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(botToken)
    .digest();
  const hash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  params.set('hash', hash);
  return params.toString();
}

const ALICE_USER = { id: PARTNER_A_ID, first_name: 'Alice', username: 'alice' };
const BOB_USER = { id: PARTNER_B_ID, first_name: 'Bob', username: 'bob' };
const STRANGER_USER = { id: STRANGER_ID, first_name: 'Mallory', username: 'mallory' };

function callApi(
  env: Env,
  path: string,
  initData: string | null,
  options?: {
    method?: string;
    body?: unknown;
    fetchFn?: typeof fetch;
  },
): Promise<Response> {
  const headers = new Headers();
  if (initData !== null) {
    headers.set('Authorization', `tma ${initData}`);
  }
  let rawBody: string | undefined;
  if (options?.body !== undefined) {
    headers.set('content-type', 'application/json');
    rawBody = JSON.stringify(options.body);
  }
  return handleFetch(
    new Request(`https://giftbot.example${path}`, {
      method: options?.method ?? 'GET',
      headers,
      body: rawBody,
    }),
    env,
    {} as ExecutionContext,
    { nowMs: () => FIXED_NOW_MS, fetchFn: options?.fetchFn },
  );
}

describe('Mini App initData auth & mode resolution', () => {
  it('validates HMAC-SHA256 signatures, expiry, allowlist, and chat_type mode rules', async () => {
    const validGroup = buildSignedInitData(ALICE_USER, { chat_type: 'supergroup' });
    const resGroup = await verifyInitData(validGroup, TEST_CONFIG, { nowMs: FIXED_NOW_MS });
    assert.equal(resGroup.ok, true);
    if (resGroup.ok) {
      assert.equal(resGroup.auth.mode, 'group');
      assert.equal(resGroup.auth.user.id, PARTNER_A_ID);
    }

    const validSender = buildSignedInitData(ALICE_USER, { chat_type: 'sender' });
    const resSender = await verifyInitData(validSender, TEST_CONFIG, { nowMs: FIXED_NOW_MS });
    assert.equal(resSender.ok, true);
    if (resSender.ok) {
      assert.equal(resSender.auth.mode, 'dm');
    }

    // Menu Button & private web_app buttons pass query_id without chat_type
    const validMenuBtn = buildSignedInitData(ALICE_USER, { query_id: 'AAHdF6IQAAAAAN0XohDhrOrc' });
    const resMenu = await verifyInitData(validMenuBtn, TEST_CONFIG, { nowMs: FIXED_NOW_MS });
    assert.equal(resMenu.ok, true);
    if (resMenu.ok) {
      assert.equal(resMenu.auth.mode, 'dm');
    }

    // No chat_type, no chat, no query_id -> fail-closed group mode
    const minimal = buildSignedInitData(ALICE_USER);
    const resMinimal = await verifyInitData(minimal, TEST_CONFIG, { nowMs: FIXED_NOW_MS });
    assert.equal(resMinimal.ok, true);
    if (resMinimal.ok) {
      assert.equal(resMinimal.auth.mode, 'group');
    }

    // Bad hash -> 401
    const badHash = validGroup.replace(/hash=[0-9a-f]+/i, `hash=${'0'.repeat(64)}`);
    const resBadHash = await verifyInitData(badHash, TEST_CONFIG, { nowMs: FIXED_NOW_MS });
    assert.deepEqual(resBadHash, {
      ok: false,
      status: 401,
      error: 'Invalid initData signature',
    });

    // Expired auth_date -> 401
    const expired = buildSignedInitData(
      ALICE_USER,
      { chat_type: 'private' },
      FIXED_AUTH_DATE - 100_000,
    );
    const resExpired = await verifyInitData(expired, TEST_CONFIG, { nowMs: FIXED_NOW_MS });
    assert.equal(resExpired.ok, false);
    if (!resExpired.ok) {
      assert.equal(resExpired.status, 401);
    }

    // Stranger -> 403
    const stranger = buildSignedInitData(STRANGER_USER, { chat_type: 'private' });
    const resStranger = await verifyInitData(stranger, TEST_CONFIG, { nowMs: FIXED_NOW_MS });
    assert.equal(resStranger.ok, false);
    if (!resStranger.ok) {
      assert.equal(resStranger.status, 403);
    }
  });
});

describe('Mini App REST API, Spoiler Isolation, Claims, Media Proxy & Assets', () => {
  it('enforces server-side spoiler isolation between Group and DM modes', async () => {
    const handle = createTestDb();
    try {
      const repos = createRepositories(handle.db);
      const env = makeEnv(handle.db);

      await repos.settings.ensureGroupSettings(GROUP_ID, 'MDL');
      await repos.settings.upsertUser({
        userId: PARTNER_A_ID,
        username: 'alice',
        displayName: 'Alice',
        dmChatId: PARTNER_A_ID,
      });
      await repos.settings.upsertUser({
        userId: PARTNER_B_ID,
        username: 'bob',
        displayName: 'Bob',
        dmChatId: PARTNER_B_ID,
      });

      const aliceGift = (
        await repos.gifts.createGroupGift({
          ownerType: 'user',
          ownerUserId: PARTNER_A_ID,
          addedByUserId: PARTNER_A_ID,
          title: 'Alice Headphones',
          priority: 1,
          priceMinor: 250_000,
          currency: 'MDL',
        })
      ).gift;

      const bobGift = (
        await repos.gifts.createGroupGift({
          ownerType: 'user',
          ownerUserId: PARTNER_B_ID,
          addedByUserId: PARTNER_B_ID,
          title: 'Bob Espresso Mug',
          priority: 2,
          priceMinor: 40_000,
          currency: 'MDL',
        })
      ).gift;

      const sharedGift = (
        await repos.gifts.createGroupGift({
          ownerType: 'shared',
          ownerUserId: null,
          addedByUserId: PARTNER_A_ID,
          title: 'Couple Board Game',
          priority: 3,
          priceMinor: 85_000,
          currency: 'MDL',
        })
      ).gift;

      // Bob claims Alice's gift with a secret note
      await repos.claims.claimGift(PARTNER_B_ID, aliceGift.id);
      await repos.claims.setSecretNote(PARTNER_B_ID, aliceGift.id, 'HIDDEN_IN_TRUNK');

      const aliceGroupAuth = buildSignedInitData(ALICE_USER, { chat_type: 'supergroup' });
      const aliceDmAuth = buildSignedInitData(ALICE_USER, { query_id: 'q_alice' });
      const bobDmAuth = buildSignedInitData(BOB_USER, { chat_type: 'private' });

      // Missing Authorization header -> 401
      const unauthRes = await callApi(env, '/api/me', null);
      assert.equal(unauthRes.status, 401);

      // Group mode GET /api/gifts NEVER exposes `claim` and sets canClaim=false
      const groupListRes = await callApi(env, '/api/gifts', aliceGroupAuth);
      assert.equal(groupListRes.status, 200);
      const groupListBody = (await groupListRes.json()) as {
        items: Array<Record<string, unknown>>;
      };
      assert.equal(groupListBody.items.length, 3);
      for (const item of groupListBody.items) {
        assert.equal(item.canClaim, false);
        assert.equal('claim' in item, false);
      }
      assert.doesNotMatch(JSON.stringify(groupListBody), /HIDDEN_IN_TRUNK/);

      // Group mode blocks claimed scope, /claim, and /given with 403
      assert.equal((await callApi(env, '/api/gifts?scope=claimed', aliceGroupAuth)).status, 403);
      assert.equal(
        (
          await callApi(env, `/api/gifts/${bobGift.id}/claim`, aliceGroupAuth, {
            method: 'POST',
            body: { action: 'claim' },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await callApi(env, `/api/gifts/${bobGift.id}/given`, aliceGroupAuth, {
            method: 'POST',
          })
        ).status,
        403,
      );

      // DM mode as Alice: own gift has NO claim key and canClaim=false; Bob's & shared have canClaim=true
      const dmListRes = await callApi(env, '/api/gifts', aliceDmAuth);
      assert.equal(dmListRes.status, 200);
      const dmListBody = (await dmListRes.json()) as {
        items: Array<{ id: number; canClaim: boolean; claim?: unknown }>;
      };
      const aliceItemInDm = dmListBody.items.find((g) => g.id === aliceGift.id);
      const bobItemInDm = dmListBody.items.find((g) => g.id === bobGift.id);
      const sharedItemInDm = dmListBody.items.find((g) => g.id === sharedGift.id);
      assert.ok(aliceItemInDm && bobItemInDm && sharedItemInDm);
      assert.equal(aliceItemInDm.canClaim, false);
      assert.equal('claim' in aliceItemInDm, false);
      assert.equal(bobItemInDm.canClaim, true);
      assert.equal(bobItemInDm.claim, null);
      assert.equal(sharedItemInDm.canClaim, true);
      assert.doesNotMatch(JSON.stringify(dmListBody), /HIDDEN_IN_TRUNK/);

      // Alice cannot claim her own gift -> 403
      const selfClaimRes = await callApi(
        env,
        `/api/gifts/${aliceGift.id}/claim`,
        aliceDmAuth,
        { method: 'POST', body: { action: 'claim' } },
      );
      assert.equal(selfClaimRes.status, 403);

      // Alice claims sharedGift + adds secret note -> Bob sees claim but NOT Alice's secret_note
      const claimShared = await callApi(
        env,
        `/api/gifts/${sharedGift.id}/claim`,
        aliceDmAuth,
        { method: 'POST', body: { action: 'claim' } },
      );
      assert.equal(claimShared.status, 200);

      const noteShared = await callApi(
        env,
        `/api/gifts/${sharedGift.id}/claim`,
        aliceDmAuth,
        { method: 'POST', body: { action: 'note', secretNote: 'ALICE_SECRET_BUYER_NOTE' } },
      );
      assert.equal(noteShared.status, 200);

      const bobInspectShared = await callApi(
        env,
        `/api/gifts/${sharedGift.id}`,
        bobDmAuth,
      );
      const bobSharedJson = (await bobInspectShared.json()) as {
        gift: { claim: { claimed_by_user_id: number; secret_note: string | null } };
      };
      assert.equal(bobSharedJson.gift.claim.claimed_by_user_id, PARTNER_A_ID);
      assert.equal(bobSharedJson.gift.claim.secret_note, null);

      // Bob cannot steal sharedGift -> 409
      const bobStealRes = await callApi(
        env,
        `/api/gifts/${sharedGift.id}/claim`,
        bobDmAuth,
        { method: 'POST', body: { action: 'purchase' } },
      );
      assert.equal(bobStealRes.status, 409);

      // Alice marks Bob's gift purchased & checks scope=claimed totals
      await callApi(env, `/api/gifts/${bobGift.id}/claim`, aliceDmAuth, {
        method: 'POST',
        body: { action: 'purchase' },
      });
      const claimedRes = await callApi(env, '/api/gifts?scope=claimed', aliceDmAuth);
      assert.equal(claimedRes.status, 200);
      const claimedBody = (await claimedRes.json()) as {
        items: Array<{ id: number }>;
        summary: {
          claimedCount: number;
          purchasedCount: number;
          claimedByCurrency: Record<string, number>;
          purchasedByCurrency: Record<string, number>;
        };
      };
      assert.equal(claimedBody.items.length, 2);
      assert.equal(claimedBody.summary.claimedCount, 1);
      assert.equal(claimedBody.summary.purchasedCount, 1);
      assert.equal(claimedBody.summary.claimedByCurrency.MDL, 85_000);
      assert.equal(claimedBody.summary.purchasedByCurrency.MDL, 40_000);

      // Mark sharedGift as given without copying secret_note into reaction_note
      const givenRes = await callApi(
        env,
        `/api/gifts/${sharedGift.id}/given`,
        aliceDmAuth,
        { method: 'POST', body: {} },
      );
      assert.equal(givenRes.status, 200);
      const dbRow = await repos.gifts.getGroupGiftById(sharedGift.id);
      assert.equal(dbRow?.status, 'gifted');
      assert.equal(dbRow?.reaction_note, null);
    } finally {
      handle.close();
    }
  });

  it('supports CRUD, filters, settings updates, signed media proxy, and ASSETS fallback', async () => {
    const handle = createTestDb();
    try {
      const repos = createRepositories(handle.db);
      const mockAssets: Fetcher = {
        fetch: async (req: RequestInfo | URL) =>
          new Response(`asset:${new URL(String(req instanceof Request ? req.url : req)).pathname}`, {
            status: 200,
          }),
        connect: () => {
          throw new Error('not implemented');
        },
      };
      const env = makeEnv(handle.db, mockAssets);
      const aliceDmAuth = buildSignedInitData(ALICE_USER, { chat_type: 'private' });
      const bobGroupAuth = buildSignedInitData(BOB_USER, { chat_type: 'group' });

      // Bootstrap Bob too
      await callApi(env, '/api/me', bobGroupAuth);

      // Create gift via POST /api/gifts
      const createRes = await callApi(env, '/api/gifts', aliceDmAuth, {
        method: 'POST',
        body: {
          title: 'Matcha Whisk Set',
          owner: 'mine',
          priority: 1,
          price: '750',
          currency: 'MDL',
          url: 'https://tea.example/whisk?utm_source=ig',
          notes: 'Bamboo handle',
        },
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as {
        gift: { id: number; priority: number; price_minor: number; title: string };
      };
      assert.equal(created.gift.priority, 1);
      assert.equal(created.gift.price_minor, 75_000);

      // Create second gift for partner
      await callApi(env, '/api/gifts', aliceDmAuth, {
        method: 'POST',
        body: {
          title: 'Running Socks',
          owner: 'partner',
          priority: 4,
          price: 200,
        },
      });

      // Filter by budget=500_1500 & search query
      const filteredRes = await callApi(
        env,
        '/api/gifts?budget=500_1500&q=matcha&sort=price_asc',
        aliceDmAuth,
      );
      const filteredBody = (await filteredRes.json()) as { items: Array<{ id: number }> };
      assert.equal(filteredBody.items.length, 1);
      assert.equal(filteredBody.items[0].id, created.gift.id);

      // PATCH /api/gifts/:id
      const patchRes = await callApi(env, `/api/gifts/${created.gift.id}`, aliceDmAuth, {
        method: 'PATCH',
        body: { priority: 2, price: 820 },
      });
      assert.equal(patchRes.status, 200);
      const patched = (await patchRes.json()) as { gift: { priority: number; price_minor: number } };
      assert.equal(patched.gift.priority, 2);
      assert.equal(patched.gift.price_minor, 82_000);

      // Attach media and test signed media proxy URL
      const mediaRows = await repos.gifts.attachMedia(created.gift.id, [
        { fileId: 'tg_file_id_123', fileUniqueId: 'uniq_123', mediaType: 'photo', position: 0 },
      ]);
      assert.equal(mediaRows.length, 1);

      const detailRes = await callApi(env, `/api/gifts/${created.gift.id}`, aliceDmAuth);
      const detailBody = (await detailRes.json()) as {
        gift: { media: Array<{ id: number; url: string }> };
      };
      const signedMediaUrl = detailBody.gift.media[0].url;
      assert.match(signedMediaUrl, /^\/api\/media\/\d+\?exp=\d+&sig=[0-9a-f]{64}$/);

      // Tampered signature -> 403
      const tamperedRes = await callApi(
        env,
        signedMediaUrl.replace(/sig=[0-9a-f]/, 'sig=f'),
        null,
      );
      assert.equal(tamperedRes.status, 403);

      // Valid signed media proxy streams bytes from Telegram without exposing bot token
      const fetchedUrls: string[] = [];
      const mockTelegramFetch: typeof fetch = async (input) => {
        const target = String(input);
        fetchedUrls.push(target);
        if (target.includes('/getFile?')) {
          return new Response(
            JSON.stringify({ ok: true, result: { file_path: 'photos/file_0.jpg' } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        });
      };

      const mediaRes = await callApi(env, signedMediaUrl, null, { fetchFn: mockTelegramFetch });
      assert.equal(mediaRes.status, 200);
      assert.equal(mediaRes.headers.get('content-type'), 'image/jpeg');
      assert.equal(mediaRes.headers.get('cache-control'), 'private, max-age=900');
      const bytes = new Uint8Array(await mediaRes.arrayBuffer());
      assert.deepEqual([...bytes], [1, 2, 3, 4]);
      assert.equal(fetchedUrls.length, 2);

      // Settings PATCH
      const settingsRes = await callApi(env, '/api/settings', aliceDmAuth, {
        method: 'PATCH',
        body: {
          auto_capture_mode: 'auto',
          photo_prompt: false,
          default_currency: 'EUR',
          partner_labels: { [String(PARTNER_B_ID)]: 'Bobby' },
          timezone: 'Europe/Bucharest',
        },
      });
      assert.equal(settingsRes.status, 200);
      const settingsJson = (await settingsRes.json()) as {
        settings: {
          auto_capture_mode: string;
          photo_prompt: boolean;
          default_currency: string;
          partner_labels: Record<string, string>;
          timezone: string;
        };
      };
      assert.equal(settingsJson.settings.auto_capture_mode, 'auto');
      assert.equal(settingsJson.settings.photo_prompt, false);
      assert.equal(settingsJson.settings.default_currency, 'EUR');
      assert.equal(settingsJson.settings.partner_labels[String(PARTNER_B_ID)], 'Bobby');
      assert.equal(settingsJson.settings.timezone, 'Europe/Bucharest');

      // DELETE /api/gifts/:id
      const delRes = await callApi(env, `/api/gifts/${created.gift.id}`, aliceDmAuth, {
        method: 'DELETE',
      });
      assert.equal(delRes.status, 200);
      assert.equal(await repos.gifts.getGroupGiftById(created.gift.id), null);

      // Non-API GET delegates to ASSETS binding
      const assetRes = await handleFetch(
        new Request('https://giftbot.example/app', { method: 'GET' }),
        env,
        {} as ExecutionContext,
      );
      assert.equal(assetRes.status, 200);
      assert.equal(await assetRes.text(), 'asset:/app');
    } finally {
      handle.close();
    }
  });
});
