import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import type { BotFullInfo } from 'grammy/types';
import { verifyInitData } from '../src/api/auth.ts';
import {
  extractLinkPreview,
  extractLinkPreviewImage,
  isPublicHttpUrl,
} from '../src/api/linkPreview.ts';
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

describe('Mini App initData auth & unified mode resolution', () => {
  it('validates HMAC-SHA256 signatures, expiry, allowlist, and returns unified mode for all launch surfaces', async () => {
    const validGroup = buildSignedInitData(ALICE_USER, { chat_type: 'supergroup' });
    const resGroup = await verifyInitData(validGroup, TEST_CONFIG, { nowMs: FIXED_NOW_MS });
    assert.equal(resGroup.ok, true);
    if (resGroup.ok) {
      assert.equal(resGroup.auth.mode, 'unified');
      assert.equal(resGroup.auth.chatType, 'supergroup');
      assert.equal(resGroup.auth.user.id, PARTNER_A_ID);
    }

    const validSender = buildSignedInitData(ALICE_USER, { chat_type: 'sender' });
    const resSender = await verifyInitData(validSender, TEST_CONFIG, { nowMs: FIXED_NOW_MS });
    assert.equal(resSender.ok, true);
    if (resSender.ok) {
      assert.equal(resSender.auth.mode, 'unified');
      assert.equal(resSender.auth.chatType, 'sender');
    }

    // Menu Button & private web_app buttons pass query_id without chat_type
    const validMenuBtn = buildSignedInitData(ALICE_USER, { query_id: 'AAHdF6IQAAAAAN0XohDhrOrc' });
    const resMenu = await verifyInitData(validMenuBtn, TEST_CONFIG, { nowMs: FIXED_NOW_MS });
    assert.equal(resMenu.ok, true);
    if (resMenu.ok) {
      assert.equal(resMenu.auth.mode, 'unified');
      assert.equal(resMenu.auth.chatType, null);
    }

    // Minimal initData also gets unified mode
    const minimal = buildSignedInitData(ALICE_USER);
    const resMinimal = await verifyInitData(minimal, TEST_CONFIG, { nowMs: FIXED_NOW_MS });
    assert.equal(resMinimal.ok, true);
    if (resMinimal.ok) {
      assert.equal(resMinimal.auth.mode, 'unified');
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

      // GET /api/me returns mode: 'unified' from group launch
      const meGroupRes = await callApi(env, '/api/me', aliceGroupAuth);
      assert.equal(meGroupRes.status, 200);
      const meGroupBody = (await meGroupRes.json()) as { mode: string };
      assert.equal(meGroupBody.mode, 'unified');

      // Group-launched Mini App as Alice: own gift has NO claim key and canClaim=false (spoiler isolation),
      // while Bob's & shared gifts have canClaim=true and claim state!
      const groupListRes = await callApi(env, '/api/gifts', aliceGroupAuth);
      assert.equal(groupListRes.status, 200);
      const groupListBody = (await groupListRes.json()) as {
        items: Array<{ id: number; canClaim: boolean; claim?: unknown }>;
      };
      assert.equal(groupListBody.items.length, 3);
      const aliceItemInGroup = groupListBody.items.find((g) => g.id === aliceGift.id);
      const bobItemInGroup = groupListBody.items.find((g) => g.id === bobGift.id);
      const sharedItemInGroup = groupListBody.items.find((g) => g.id === sharedGift.id);
      assert.ok(aliceItemInGroup && bobItemInGroup && sharedItemInGroup);
      assert.equal(aliceItemInGroup.canClaim, false);
      assert.equal('claim' in aliceItemInGroup, false);
      assert.equal(bobItemInGroup.canClaim, true);
      assert.equal(bobItemInGroup.claim, null);
      assert.equal(sharedItemInGroup.canClaim, true);
      assert.doesNotMatch(JSON.stringify(groupListBody), /HIDDEN_IN_TRUNK/);

      // Group-launched GET /api/gifts/:id on Alice's own gift also hides claim
      const ownDetailRes = await callApi(env, `/api/gifts/${aliceGift.id}`, aliceGroupAuth);
      assert.equal(ownDetailRes.status, 200);
      const ownDetailBody = (await ownDetailRes.json()) as { gift: Record<string, unknown> };
      assert.equal(ownDetailBody.gift.canClaim, false);
      assert.equal('claim' in ownDetailBody.gift, false);
      assert.doesNotMatch(JSON.stringify(ownDetailBody), /HIDDEN_IN_TRUNK/);

      // Group-launched Mini App allows claimed scope and claiming partner's gift, while blocking own gift
      assert.equal((await callApi(env, '/api/gifts?scope=claimed', aliceGroupAuth)).status, 200);
      assert.equal(
        (
          await callApi(env, `/api/gifts/${aliceGift.id}/claim`, aliceGroupAuth, {
            method: 'POST',
            body: { action: 'claim' },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await callApi(env, `/api/gifts/${bobGift.id}/claim`, aliceGroupAuth, {
            method: 'POST',
            body: { action: 'claim' },
          })
        ).status,
        200,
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

      const mockNoopFetch: typeof fetch = async (input) => {
        if (String(input).startsWith('https://api.telegram.org/')) {
          return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response('not found', { status: 404 });
      };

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
        fetchFn: mockNoopFetch,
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
        fetchFn: mockNoopFetch,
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

  it('supports secret gift ideas (visibility="secret") visible only to the creator', async () => {
    const handle = createTestDb();
    try {
      const env = makeEnv(handle.db);
      const aliceAuth = buildSignedInitData(ALICE_USER, { chat_type: 'supergroup' });
      const bobAuth = buildSignedInitData(BOB_USER, { chat_type: 'supergroup' });

      // Bootstrap both users
      await callApi(env, '/api/me', aliceAuth);
      await callApi(env, '/api/me', bobAuth);

      // Rejects secret gift when owner is mine or shared
      const badMine = await callApi(env, '/api/gifts', aliceAuth, {
        method: 'POST',
        body: { title: 'Self secret', owner: 'mine', visibility: 'secret' },
      });
      assert.equal(badMine.status, 400);

      const badShared = await callApi(env, '/api/gifts', aliceAuth, {
        method: 'POST',
        body: { title: 'Shared secret', owner: 'shared', visibility: 'secret' },
      });
      assert.equal(badShared.status, 400);

      // Alice creates a secret gift for Bob
      const createRes = await callApi(env, '/api/gifts', aliceAuth, {
        method: 'POST',
        body: {
          title: 'Surprise Vinyl Record',
          owner: 'partner',
          visibility: 'secret',
          priority: 1,
          price: 900,
        },
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as {
        gift: { id: number; visibility: string; canClaim: boolean };
      };
      assert.equal(created.gift.visibility, 'secret');
      assert.equal(created.gift.canClaim, true);
      const secretId = created.gift.id;

      // Alice sees it in gallery, detail, can claim it, and can edit title (but not switch owner)
      const aliceList = (await (await callApi(env, '/api/gifts', aliceAuth)).json()) as {
        items: Array<{ id: number }>;
      };
      assert.equal(aliceList.items.some((g) => g.id === secretId), true);

      const badOwnerPatch = await callApi(env, `/api/gifts/${secretId}`, aliceAuth, {
        method: 'PATCH',
        body: { owner: 'mine' },
      });
      assert.equal(badOwnerPatch.status, 400);

      const goodPatch = await callApi(env, `/api/gifts/${secretId}`, aliceAuth, {
        method: 'PATCH',
        body: { title: 'Surprise Limited Vinyl' },
      });
      assert.equal(goodPatch.status, 200);

      const claimRes = await callApi(env, `/api/gifts/${secretId}/claim`, aliceAuth, {
        method: 'POST',
        body: { action: 'claim' },
      });
      assert.equal(claimRes.status, 200);

      // Bob NEVER sees it anywhere
      const bobList = (await (await callApi(env, '/api/gifts', bobAuth)).json()) as {
        items: Array<{ id: number }>;
      };
      assert.equal(bobList.items.length, 0);
      assert.equal((await callApi(env, `/api/gifts/${secretId}`, bobAuth)).status, 404);
      assert.equal(
        (
          await callApi(env, `/api/gifts/${secretId}`, bobAuth, {
            method: 'PATCH',
            body: { title: 'Snooped' },
          })
        ).status,
        404,
      );
      assert.equal(
        (await callApi(env, `/api/gifts/${secretId}`, bobAuth, { method: 'DELETE' })).status,
        404,
      );
      assert.equal(
        (
          await callApi(env, `/api/gifts/${secretId}/claim`, bobAuth, {
            method: 'POST',
            body: { action: 'claim' },
          })
        ).status,
        403,
      );

      // Alice deletes it cleanly
      assert.equal(
        (await callApi(env, `/api/gifts/${secretId}`, aliceAuth, { method: 'DELETE' })).status,
        200,
      );
    } finally {
      handle.close();
    }
  });

  it('extracts link preview photos (og:image / twitter:image), proxies ext: media, and enforces SSRF protection', async () => {
    // Unit-check SSRF URL validation
    for (const blocked of [
      'http://localhost/img.png',
      'http://127.0.0.1/img.png',
      'http://10.0.0.5/img.png',
      'http://192.168.1.1/img.png',
      'http://169.254.169.254/latest/meta-data/',
      'http://172.16.0.1/img.png',
      'http://[::1]/img.png',
      'http://printer.local/img.png',
      'http://api.internal/img.png',
      'file:///etc/passwd',
    ]) {
      assert.equal(isPublicHttpUrl(blocked), null, `Expected SSRF URL to be blocked: ${blocked}`);
    }
    assert.ok(isPublicHttpUrl('https://shop.example/product') !== null);

    // Unit-check og:image parsing (reversed attributes, relative URL, HTML entities) & direct image URL
    const htmlFetch: typeof fetch = async (input) => {
      const target = String(input);
      if (target === 'https://shop.example/item') {
        return new Response(
          '<html><head><meta content="/cdn/img.jpg?w=800&amp;q=90" property="og:image"></head></html>',
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
        );
      }
      if (target === 'https://shop.example/twitter-only') {
        return new Response(
          '<html><head><meta name="twitter:image" content="https://cdn.example/tw.png"></head></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      if (target === 'https://cdn.example/direct.webp') {
        return new Response(new Uint8Array([9, 8, 7]), {
          status: 200,
          headers: { 'content-type': 'image/webp' },
        });
      }
      return new Response('not found', { status: 404 });
    };

    assert.equal(
      await extractLinkPreviewImage('https://shop.example/item', htmlFetch),
      'https://shop.example/cdn/img.jpg?w=800&q=90',
    );
    assert.equal(
      await extractLinkPreviewImage('https://shop.example/twitter-only', htmlFetch),
      'https://cdn.example/tw.png',
    );
    assert.equal(
      await extractLinkPreviewImage('https://cdn.example/direct.webp', htmlFetch),
      'https://cdn.example/direct.webp',
    );
    assert.equal(await extractLinkPreviewImage('http://127.0.0.1/secret', htmlFetch), null);

    // End-to-end API POST + PATCH + GET /api/media/:id for ext: preview photo
    const handle = createTestDb();
    try {
      const repos = createRepositories(handle.db);
      const env = makeEnv(handle.db);
      const aliceAuth = buildSignedInitData(ALICE_USER, { chat_type: 'supergroup' });

      const mockPreviewFetch: typeof fetch = async (input) => {
        const target = String(input);
        if (target === 'https://store.example/camera') {
          return new Response(
            '<html><head><meta property="og:image" content="https://cdn.store.example/cam.jpg"></head></html>',
            { status: 200, headers: { 'content-type': 'text/html' } },
          );
        }
        if (target === 'https://cdn.store.example/cam.jpg') {
          return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), {
            status: 200,
            headers: { 'content-type': 'image/jpeg' },
          });
        }
        if (target === 'https://store.example/lens') {
          return new Response(
            '<html><head><link rel="image_src" href="https://cdn.store.example/lens.png"></head></html>',
            { status: 200, headers: { 'content-type': 'text/html' } },
          );
        }
        return new Response('not found', { status: 404 });
      };

      // POST /api/gifts extracts og:image and stores ext: photo
      const createRes = await callApi(env, '/api/gifts', aliceAuth, {
        method: 'POST',
        body: {
          title: 'Film Camera',
          owner: 'mine',
          url: 'https://store.example/camera',
        },
        fetchFn: mockPreviewFetch,
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as {
        gift: { id: number; media: Array<{ id: number; url: string }> };
      };
      assert.equal(created.gift.media.length, 1);

      // Signed /api/media/:id streams ext: image with private cache-control & nosniff
      const proxyRes = await callApi(env, created.gift.media[0].url, null, {
        fetchFn: mockPreviewFetch,
      });
      assert.equal(proxyRes.status, 200);
      assert.equal(proxyRes.headers.get('content-type'), 'image/jpeg');
      assert.equal(proxyRes.headers.get('cache-control'), 'private, max-age=900');
      assert.equal(proxyRes.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual([...new Uint8Array(await proxyRes.arrayBuffer())], [0xff, 0xd8, 0xff, 0xe0]);

      // PATCH /api/gifts/:id adding URL to a gift with 0 photos extracts preview photo
      const noUrlRes = await callApi(env, '/api/gifts', aliceAuth, {
        method: 'POST',
        body: { title: 'Camera Lens', owner: 'mine' },
        fetchFn: mockPreviewFetch,
      });
      const noUrlGift = ((await noUrlRes.json()) as { gift: { id: number; media: unknown[] } }).gift;
      assert.equal(noUrlGift.media.length, 0);

      const patchRes = await callApi(env, `/api/gifts/${noUrlGift.id}`, aliceAuth, {
        method: 'PATCH',
        body: { url: 'https://store.example/lens' },
        fetchFn: mockPreviewFetch,
      });
      assert.equal(patchRes.status, 200);
      const patched = (await patchRes.json()) as { gift: { media: Array<{ id: number }> } };
      assert.equal(patched.gift.media.length, 1);

      // SSRF guard in /api/media/:id blocks private ext: URLs with 403
      const ssrfMedia = await repos.gifts.attachMedia(noUrlGift.id, [
        {
          fileId: 'ext:http://169.254.169.254/latest/meta-data/',
          fileUniqueId: 'ext:ssrf_test',
          mediaType: 'photo',
        },
      ]);
      const ssrfDetail = (
        await (await callApi(env, `/api/gifts/${noUrlGift.id}`, aliceAuth)).json()
      ) as { gift: { media: Array<{ id: number; url: string }> } };
      const ssrfItem = ssrfDetail.gift.media.find((m) => m.id === ssrfMedia[ssrfMedia.length - 1].id);
      assert.ok(ssrfItem);
      const ssrfRes = await callApi(env, ssrfItem.url, null, { fetchFn: mockPreviewFetch });
      assert.equal(ssrfRes.status, 403);
    } finally {
      handle.close();
    }
  });

  it('notifies the group on POST /api/gifts for group gifts (with photo, fallback, custom labels) and sends ZERO messages for secret gifts', async () => {
    const handle = createTestDb();
    try {
      const env = makeEnv(handle.db);
      const aliceAuth = buildSignedInitData(ALICE_USER, { chat_type: 'supergroup' });
      const bobAuth = buildSignedInitData(BOB_USER, { chat_type: 'supergroup' });

      // Bootstrap both users and set custom partner labels
      await callApi(env, '/api/me', aliceAuth);
      await callApi(env, '/api/me', bobAuth);
      await callApi(env, '/api/settings', aliceAuth, {
        method: 'PATCH',
        body: {
          partner_labels: {
            [String(PARTNER_A_ID)]: 'Ally',
            [String(PARTNER_B_ID)]: 'Bobby',
          },
        },
      });

      interface TelegramCall {
        method: string;
        body: Record<string, unknown>;
      }
      const tgCalls: TelegramCall[] = [];
      let failNextSendPhoto = false;
      let throwNextSendMessage = false;

      const mockFetch: typeof fetch = async (input, init) => {
        const target = String(input);
        if (target === 'https://shop.example/watch') {
          return new Response(
            '<html><head><meta property="og:image" content="https://cdn.shop.example/watch.jpg"></head></html>',
            { status: 200, headers: { 'content-type': 'text/html' } },
          );
        }
        if (target === 'https://shop.example/broken-img') {
          return new Response(
            '<html><head><meta property="og:image" content="https://cdn.shop.example/blocked.jpg"></head></html>',
            { status: 200, headers: { 'content-type': 'text/html' } },
          );
        }
        const tgMatch = /^https:\/\/api\.telegram\.org\/bot[^/]+\/(sendMessage|sendPhoto)$/.exec(
          target,
        );
        if (tgMatch !== null) {
          const method = tgMatch[1];
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          tgCalls.push({ method, body });
          if (method === 'sendPhoto' && failNextSendPhoto) {
            failNextSendPhoto = false;
            return new Response(
              JSON.stringify({ ok: false, error_code: 400, description: 'failed to get HTTP URL content' }),
              { status: 400, headers: { 'content-type': 'application/json' } },
            );
          }
          if (method === 'sendMessage' && throwNextSendMessage) {
            throwNextSendMessage = false;
            throw new Error('simulated network failure');
          }
          return new Response(JSON.stringify({ ok: true, result: { message_id: 900 } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response('not found', { status: 404 });
      };

      // 1. Group gift without photo -> sendMessage with custom labels, notes, price, Open the Gift button
      const res1 = await callApi(env, '/api/gifts', aliceAuth, {
        method: 'POST',
        body: {
          title: 'Leather Wallet',
          owner: 'partner',
          priority: 1,
          price: 1200,
          notes: 'Dark brown',
        },
        fetchFn: mockFetch,
      });
      assert.equal(res1.status, 201);
      const gift1 = ((await res1.json()) as { gift: { id: number } }).gift;

      assert.equal(tgCalls.length, 1);
      assert.equal(tgCalls[0].method, 'sendMessage');
      assert.equal(tgCalls[0].body.chat_id, GROUP_ID);
      assert.equal(tgCalls[0].body.parse_mode, 'HTML');
      assert.deepEqual(tgCalls[0].body.link_preview_options, { is_disabled: true });
      const text1 = String(tgCalls[0].body.text);
      assert.match(text1, /🎁 <b>A new gift was added by Ally<\/b>/);
      assert.match(text1, /<b>Leather Wallet<\/b>/);
      assert.match(text1, /🔥 · 👤 Bobby · 💰 1200 MDL/);
      assert.match(text1, /📝 Dark brown/);
      assert.deepEqual(tgCalls[0].body.reply_markup, {
        inline_keyboard: [
          [
            {
              text: '🎁 Open the Gift',
              url: `https://t.me/couple_gift_test_bot/app?startapp=gift_${gift1.id}`,
            },
          ],
        ],
      });

      // 2. Group gift with og:image -> sendPhoto with stripped external URL
      tgCalls.length = 0;
      const res2 = await callApi(env, '/api/gifts', aliceAuth, {
        method: 'POST',
        body: {
          title: 'Classic Watch',
          owner: 'mine',
          priority: 2,
          url: 'https://shop.example/watch',
        },
        fetchFn: mockFetch,
      });
      assert.equal(res2.status, 201);
      const gift2 = ((await res2.json()) as { gift: { id: number } }).gift;

      assert.equal(tgCalls.length, 1);
      assert.equal(tgCalls[0].method, 'sendPhoto');
      assert.equal(tgCalls[0].body.chat_id, GROUP_ID);
      assert.equal(tgCalls[0].body.photo, 'https://cdn.shop.example/watch.jpg');
      assert.match(String(tgCalls[0].body.caption), /A new gift was added by Ally/);
      assert.match(String(tgCalls[0].body.caption), /Classic Watch/);
      assert.match(String(tgCalls[0].body.caption), /shop\.example/);
      assert.deepEqual(tgCalls[0].body.reply_markup, {
        inline_keyboard: [
          [
            {
              text: '🎁 Open the Gift',
              url: `https://t.me/couple_gift_test_bot/app?startapp=gift_${gift2.id}`,
            },
          ],
        ],
      });

      // 3. Group gift with external image that Telegram fails to fetch -> falls back to sendMessage
      tgCalls.length = 0;
      failNextSendPhoto = true;
      const res3 = await callApi(env, '/api/gifts', aliceAuth, {
        method: 'POST',
        body: {
          title: 'Silk Scarf',
          owner: 'shared',
          url: 'https://shop.example/broken-img',
        },
        fetchFn: mockFetch,
      });
      assert.equal(res3.status, 201);
      assert.equal(tgCalls.length, 2);
      assert.equal(tgCalls[0].method, 'sendPhoto');
      assert.equal(tgCalls[1].method, 'sendMessage');
      assert.match(String(tgCalls[1].body.text), /Silk Scarf/);
      assert.match(String(tgCalls[1].body.text), /💑 Shared/);

      // 4. Notification network failure does NOT fail the 201 gift creation
      tgCalls.length = 0;
      throwNextSendMessage = true;
      const res4 = await callApi(env, '/api/gifts', aliceAuth, {
        method: 'POST',
        body: {
          title: 'Resilient Gift',
          owner: 'mine',
        },
        fetchFn: mockFetch,
      });
      assert.equal(res4.status, 201);
      assert.equal(tgCalls.length, 1);

      // 5. STRICT SPOILER GUARD: Secret gift sends ZERO Telegram group messages!
      tgCalls.length = 0;
      const secretRes = await callApi(env, '/api/gifts', aliceAuth, {
        method: 'POST',
        body: {
          title: 'Top Secret Anniversary Ring',
          owner: 'partner',
          visibility: 'secret',
          priority: 1,
          price: 5000,
          notes: 'Hidden in drawer',
        },
        fetchFn: mockFetch,
      });
      assert.equal(secretRes.status, 201);
      assert.equal(tgCalls.length, 0);
    } finally {
      handle.close();
    }
  });

  it('persists per-user language in prefs_json, validates PATCH /api/settings language, and localizes group notifications', async () => {
    const handle = createTestDb();
    try {
      const repos = createRepositories(handle.db);
      const env = makeEnv(handle.db);
      const aliceAuth = buildSignedInitData(ALICE_USER, { chat_type: 'supergroup' });
      const bobAuth = buildSignedInitData(BOB_USER, { chat_type: 'supergroup' });

      // Default language is 'en' on GET /api/me and GET /api/settings
      const meDefaultRes = await callApi(env, '/api/me', aliceAuth);
      assert.equal(meDefaultRes.status, 200);
      const meDefault = (await meDefaultRes.json()) as { settings: { language: string } };
      assert.equal(meDefault.settings.language, 'en');

      const settingsDefaultRes = await callApi(env, '/api/settings', bobAuth);
      assert.equal(settingsDefaultRes.status, 200);
      const settingsDefault = (await settingsDefaultRes.json()) as {
        settings: { language: string };
      };
      assert.equal(settingsDefault.settings.language, 'en');

      // Seed an unrelated key in Alice's prefs_json to verify preservation
      await repos.settings.updateUserPrefs(
        PARTNER_A_ID,
        JSON.stringify({ customKey: 'keep-me' }),
      );

      // Invalid language -> 400
      const invalidRes = await callApi(env, '/api/settings', aliceAuth, {
        method: 'PATCH',
        body: { language: 'fr' },
      });
      assert.equal(invalidRes.status, 400);

      // PATCH Alice to 'ro' and Bob to 'ru'
      const roRes = await callApi(env, '/api/settings', aliceAuth, {
        method: 'PATCH',
        body: { language: 'ro' },
      });
      assert.equal(roRes.status, 200);
      const roJson = (await roRes.json()) as { settings: { language: string } };
      assert.equal(roJson.settings.language, 'ro');

      const aliceRow = await repos.settings.getUserById(PARTNER_A_ID);
      assert.deepEqual(JSON.parse(aliceRow?.prefs_json ?? '{}'), {
        customKey: 'keep-me',
        language: 'ro',
      });

      const ruRes = await callApi(env, '/api/settings', bobAuth, {
        method: 'PATCH',
        body: { language: 'ru' },
      });
      assert.equal(ruRes.status, 200);
      const ruJson = (await ruRes.json()) as { settings: { language: string } };
      assert.equal(ruJson.settings.language, 'ru');

      // GET /api/me reflects each user's own saved language independently
      const aliceMe = (await (await callApi(env, '/api/me', aliceAuth)).json()) as {
        settings: { language: string };
      };
      const bobMe = (await (await callApi(env, '/api/me', bobAuth)).json()) as {
        settings: { language: string };
      };
      assert.equal(aliceMe.settings.language, 'ro');
      assert.equal(bobMe.settings.language, 'ru');

      // Localized group notifications when Romanian / Russian user adds a gift
      const tgCalls: Array<{ method: string; body: Record<string, unknown> }> = [];
      const mockTgFetch: typeof fetch = async (input, init) => {
        const target = String(input);
        const tgMatch = /^https:\/\/api\.telegram\.org\/bot[^/]+\/(sendMessage|sendPhoto)$/.exec(
          target,
        );
        if (tgMatch !== null) {
          tgCalls.push({
            method: tgMatch[1],
            body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
          });
          return new Response(JSON.stringify({ ok: true, result: { message_id: 901 } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response('not found', { status: 404 });
      };

      const roGiftRes = await callApi(env, '/api/gifts', aliceAuth, {
        method: 'POST',
        body: { title: 'Espressor', owner: 'shared', priority: 1, price: 2500 },
        fetchFn: mockTgFetch,
      });
      assert.equal(roGiftRes.status, 201);
      const roGiftId = ((await roGiftRes.json()) as { gift: { id: number } }).gift.id;
      assert.equal(tgCalls.length, 1);
      assert.match(
        String(tgCalls[0].body.text),
        /🎁 <b>Un cadou nou a fost adăugat de Alice<\/b>/,
      );
      assert.match(String(tgCalls[0].body.text), /💑 Comun/);
      assert.deepEqual(tgCalls[0].body.reply_markup, {
        inline_keyboard: [
          [
            {
              text: '🎁 Deschide cadoul',
              url: `https://t.me/couple_gift_test_bot/app?startapp=gift_${roGiftId}`,
            },
          ],
        ],
      });

      tgCalls.length = 0;
      const ruGiftRes = await callApi(env, '/api/gifts', bobAuth, {
        method: 'POST',
        body: { title: 'Кофемолка', owner: 'shared', priority: 2 },
        fetchFn: mockTgFetch,
      });
      assert.equal(ruGiftRes.status, 201);
      const ruGiftId = ((await ruGiftRes.json()) as { gift: { id: number } }).gift.id;
      assert.equal(tgCalls.length, 1);
      assert.match(String(tgCalls[0].body.text), /🎁 <b>Новый подарок добавлен: Bob<\/b>/);
      assert.match(String(tgCalls[0].body.text), /💑 Общий/);
      assert.deepEqual(tgCalls[0].body.reply_markup, {
        inline_keyboard: [
          [
            {
              text: '🎁 Открыть подарок',
              url: `https://t.me/couple_gift_test_bot/app?startapp=gift_${ruGiftId}`,
            },
          ],
        ],
      });
    } finally {
      handle.close();
    }
  });

  it('supports uploaded photos on POST/PATCH, multipart Telegram sendPhoto, and JSON-LD / 403 retry link previews', async () => {
    // 1. JSON-LD Product.image & 403 -> facebookexternalhit retry fallback
    let seenUserAgents: string[] = [];
    const retryAndJsonLdFetch: typeof fetch = async (input, init) => {
      const target = String(input);
      const headers = new Headers(init?.headers);
      seenUserAgents.push(headers.get('user-agent') ?? '');
      if (target === 'https://cf-store.example/curler') {
        if (seenUserAgents.length === 1) {
          return new Response('Forbidden', { status: 403 });
        }
        return new Response(
          '<html><head><script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","image":["https://cdn.cf-store.example/curler.jpg"]}</script></head></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const jsonLdImg = await extractLinkPreviewImage(
      'https://cf-store.example/curler',
      retryAndJsonLdFetch,
    );
    assert.equal(jsonLdImg, 'https://cdn.cf-store.example/curler.jpg');
    assert.equal(seenUserAgents.length, 2);
    assert.match(seenUserAgents[1], /facebookexternalhit/);

    // 2. Uploaded photos on POST /api/gifts, PATCH /api/gifts/:id, GET /api/media/:id, and multipart sendPhoto
    const handle = createTestDb();
    try {
      const env = makeEnv(handle.db);
      const aliceAuth = buildSignedInitData(ALICE_USER, { chat_type: 'supergroup' });
      const bobAuth = buildSignedInitData(BOB_USER, { chat_type: 'supergroup' });
      await callApi(env, '/api/me', bobAuth);

      // Tiny 1x1 PNG data URL
      const pngBase64 =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const pngDataUrl = `data:image/png;base64,${pngBase64}`;
      const pngDataUrl2 = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')}`;

      // Invalid photo payload -> 400
      const invalidPhotoRes = await callApi(env, '/api/gifts', aliceAuth, {
        method: 'POST',
        body: { title: 'Bad Photo', owner: 'mine', photos: ['not-a-data-url'] },
      });
      assert.equal(invalidPhotoRes.status, 400);

      let multipartCallSeen = false;
      const mockTgFetch: typeof fetch = async (input, init) => {
        const target = String(input);
        if (target.endsWith('/sendPhoto') && init?.body instanceof FormData) {
          multipartCallSeen = true;
          const photoEntry = init.body.get('photo') as unknown;
          assert.ok(
            typeof photoEntry === 'object' &&
              photoEntry !== null &&
              'size' in photoEntry &&
              typeof (photoEntry as { size: unknown }).size === 'number' &&
              (photoEntry as { size: number }).size > 0,
          );
          return new Response(JSON.stringify({ ok: true, result: { message_id: 950 } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ ok: true, result: { message_id: 951 } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      };

      const createRes = await callApi(env, '/api/gifts', aliceAuth, {
        method: 'POST',
        body: {
          title: 'Secret Scarf',
          owner: 'partner',
          visibility: 'secret',
          photos: [pngDataUrl],
        },
        fetchFn: mockTgFetch,
      });
      assert.equal(createRes.status, 201);
      const secretCreated = (await createRes.json()) as {
        gift: { id: number; media: Array<{ id: number; url: string }> };
      };
      assert.equal(secretCreated.gift.media.length, 1);
      assert.equal(multipartCallSeen, false, 'Secret gifts must never send Telegram notifications');

      // Public gift with uploaded photo sends multipart sendPhoto and serves bytes via /api/media/:id
      const publicRes = await callApi(env, '/api/gifts', aliceAuth, {
        method: 'POST',
        body: { title: 'Ceramic Vase', owner: 'mine', photos: [pngDataUrl] },
        fetchFn: mockTgFetch,
      });
      assert.equal(publicRes.status, 201);
      assert.equal(multipartCallSeen, true);
      const publicGift = (await publicRes.json()) as {
        gift: { id: number; media: Array<{ id: number; url: string }> };
      };
      const mediaId1 = publicGift.gift.media[0].id;

      const mediaBytesRes = await callApi(env, publicGift.gift.media[0].url, null);
      assert.equal(mediaBytesRes.status, 200);
      assert.equal(mediaBytesRes.headers.get('content-type'), 'image/png');
      const servedBytes = Buffer.from(await mediaBytesRes.arrayBuffer());
      assert.equal(servedBytes.toString('base64'), pngBase64);

      // PATCH adds second photo and removes first photo
      const patchRes = await callApi(env, `/api/gifts/${publicGift.gift.id}`, aliceAuth, {
        method: 'PATCH',
        body: { removeMediaIds: [mediaId1], addPhotos: [pngDataUrl2] },
      });
      assert.equal(patchRes.status, 200);
      const patched = (await patchRes.json()) as {
        gift: { media: Array<{ id: number; url: string }> };
      };
      assert.equal(patched.gift.media.length, 1);
      assert.notEqual(patched.gift.media[0].id, mediaId1);

      // Partner cannot delete media on Alice's secret gift (returns 404)
      const bobStealDel = await callApi(
        env,
        `/api/gifts/${secretCreated.gift.id}`,
        bobAuth,
        {
          method: 'PATCH',
          body: { removeMediaIds: [secretCreated.gift.media[0].id] },
        },
      );
      assert.equal(bobStealDel.status, 404);
    } finally {
      handle.close();
    }
  });

  it('extracts and cleans page titles with extractLinkPreview (og:title, twitter:title, JSON-LD, <title>, and fallbacks)', async () => {
    const previewFetch: typeof fetch = async (input) => {
      const target = String(input);
      if (target === 'https://enter.online/aparate/remington-ci5538-cilindrica-black') {
        return new Response(
          '<html><head><meta property="og:title" content="Ondulator de păr Remington Ci5538 Cilindrică/ Black | ENTER.ONLINE"><meta property="og:image" content="https://enter.online/img/curler.jpg"></head></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      if (target === 'https://audio.example/headphones') {
        return new Response(
          '<html><head><meta name="twitter:title" content="Sony WH-1000XM5 - Black"></head></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      if (target === 'https://shop.example/jsonld') {
        return new Response(
          '<html><head><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite","name":"Shop Example"},{"@type":"Product","name":"Mechanical Keyboard - Shop.example"}]}</script><title>Fallback Page Title | Shop.example</title></head></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      if (target === 'https://blog.example/doc-title') {
        return new Response(
          '<html><head><title>Minimalist Desk Lamp &amp; Clock — Blog</title></head></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      if (target === 'https://blocked.example/item') {
        return new Response(
          '<html><head><title>Just a moment...</title></head></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      if (target === 'https://cdn.example/photo.png') {
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('not found', { status: 404 });
    };

    assert.deepEqual(
      await extractLinkPreview(
        'https://enter.online/aparate/remington-ci5538-cilindrica-black',
        previewFetch,
      ),
      {
        imageUrl: 'https://enter.online/img/curler.jpg',
        title: 'Ondulator de păr Remington Ci5538 Cilindrică/ Black',
      },
    );

    assert.deepEqual(
      await extractLinkPreview('https://audio.example/headphones', previewFetch),
      {
        imageUrl: null,
        title: 'Sony WH-1000XM5 - Black',
      },
    );

    assert.deepEqual(
      await extractLinkPreview('https://shop.example/jsonld', previewFetch),
      {
        imageUrl: null,
        title: 'Mechanical Keyboard',
      },
    );

    assert.deepEqual(
      await extractLinkPreview('https://blog.example/doc-title', previewFetch),
      {
        imageUrl: null,
        title: 'Minimalist Desk Lamp & Clock',
      },
    );

    assert.deepEqual(
      await extractLinkPreview('https://blocked.example/item', previewFetch),
      {
        imageUrl: null,
        title: null,
      },
    );

    assert.deepEqual(
      await extractLinkPreview('https://cdn.example/photo.png', previewFetch),
      {
        imageUrl: 'https://cdn.example/photo.png',
        title: null,
      },
    );
  });
});
