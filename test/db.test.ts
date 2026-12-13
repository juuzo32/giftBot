import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createRepositories } from '../src/db/client.ts';
import type { ForceReplyEditSession, Repositories } from '../src/types.ts';
import { createTestDb, type TestDbHandle } from './helpers/d1-mock.ts';

const GROUP_ID = -1001111222333;
const PARTNER_A = 1001;
const PARTNER_B = 2002;

async function setupCouple(handle: TestDbHandle): Promise<Repositories> {
  const repos = createRepositories(handle.db);
  await repos.settings.ensureGroupSettings(GROUP_ID, 'MDL');
  await repos.settings.upsertUser({
    userId: PARTNER_A,
    username: 'alice',
    displayName: 'Alice',
    dmChatId: PARTNER_A,
    timezone: 'Europe/Chisinau',
  });
  await repos.settings.upsertUser({
    userId: PARTNER_B,
    username: 'bob',
    displayName: 'Bob',
    dmChatId: PARTNER_B,
    timezone: 'Europe/Chisinau',
  });
  return repos;
}

describe('SettingsRepository', () => {
  it('ensureGroupSettings seeds once and preserves subsequent updates', async () => {
    const handle = createTestDb();
    try {
      const repos = createRepositories(handle.db);
      assert.equal(await repos.settings.getGroupSettings(), null);

      const seeded = await repos.settings.ensureGroupSettings(GROUP_ID, 'mdl');
      assert.equal(seeded.id, 1);
      assert.equal(seeded.active_group_id, GROUP_ID);
      assert.equal(seeded.active_panel_message_id, null);
      assert.equal(seeded.default_currency, 'MDL');
      assert.equal(seeded.auto_capture_mode, 'prompt');
      assert.equal(seeded.photo_prompt, 1);

      const updated = await repos.settings.updateGroupSettings({
        defaultCurrency: 'eur',
        autoCaptureMode: 'auto',
        photoPrompt: 0,
      });
      assert.equal(updated.default_currency, 'EUR');
      assert.equal(updated.auto_capture_mode, 'auto');
      assert.equal(updated.photo_prompt, 0);

      // Re-calling ensureGroupSettings must not clobber existing row
      const ensuredAgain = await repos.settings.ensureGroupSettings(-999, 'USD');
      assert.equal(ensuredAgain.active_group_id, GROUP_ID);
      assert.equal(ensuredAgain.default_currency, 'EUR');
      assert.equal(ensuredAgain.auto_capture_mode, 'auto');
    } finally {
      handle.close();
    }
  });

  it('updateGroupSettings fails loudly when singleton row is uninitialized', async () => {
    const handle = createTestDb();
    try {
      const repos = createRepositories(handle.db);
      await assert.rejects(
        () => repos.settings.updateGroupSettings({ autoCaptureMode: 'off' }),
        /has not been initialized/,
      );
    } finally {
      handle.close();
    }
  });

  it('upsertUser preserves existing non-null dm_chat_id when omitted or null', async () => {
    const handle = createTestDb();
    try {
      const repos = createRepositories(handle.db);

      const initial = await repos.settings.upsertUser({
        userId: PARTNER_A,
        username: 'alice',
        displayName: 'Alice',
        dmChatId: 50001,
        timezone: 'Europe/Chisinau',
      });
      assert.equal(initial.dm_chat_id, 50001);
      assert.equal(initial.username, 'alice');

      // Group interaction where dmChatId is omitted and username is omitted
      const afterGroupOmitted = await repos.settings.upsertUser({
        userId: PARTNER_A,
        displayName: 'Alice Updated',
      });
      assert.equal(afterGroupOmitted.display_name, 'Alice Updated');
      assert.equal(afterGroupOmitted.dm_chat_id, 50001);
      assert.equal(afterGroupOmitted.username, 'alice');
      assert.equal(afterGroupOmitted.timezone, 'Europe/Chisinau');

      // Explicit null dmChatId must ALSO preserve existing non-null dm_chat_id
      const afterNullDm = await repos.settings.upsertUser({
        userId: PARTNER_A,
        username: null,
        displayName: 'Alice No Handle',
        dmChatId: null,
      });
      assert.equal(afterNullDm.dm_chat_id, 50001);
      assert.equal(afterNullDm.username, null);

      // Partner lookup & listing
      await repos.settings.upsertUser({
        userId: PARTNER_B,
        username: 'bob',
        displayName: 'Bob',
      });
      const users = await repos.settings.listUsers();
      assert.deepEqual(
        users.map((u) => u.user_id),
        [PARTNER_A, PARTNER_B],
      );
      assert.equal((await repos.settings.getPartner(PARTNER_A))?.user_id, PARTNER_B);
      assert.equal((await repos.settings.getPartner(PARTNER_B))?.user_id, PARTNER_A);
    } finally {
      handle.close();
    }
  });

  it('migrateGroupId atomically updates group_settings, gifts, and gift_messages', async () => {
    const handle = createTestDb();
    try {
      const repos = await setupCouple(handle);
      const newGroupId = -1009999888777;

      const { gift } = await repos.gifts.createGroupGift({
        ownerType: 'user',
        ownerUserId: PARTNER_A,
        addedByUserId: PARTNER_A,
        title: 'Coffee grinder',
        sourceChatId: GROUP_ID,
        sourceMessageId: 42,
      });
      await repos.gifts.recordGiftMessage(GROUP_ID, 43, gift.id, 'bot_card');
      // Also record an unrelated DM message that must NOT be migrated
      await repos.gifts.recordGiftMessage(PARTNER_B, 99, gift.id, 'bot_card');
      await repos.settings.setActivePanelMessageId(888);
      assert.equal((await repos.settings.getGroupSettings())?.active_panel_message_id, 888);

      await repos.settings.migrateGroupId(GROUP_ID, newGroupId);

      const settings = await repos.settings.getGroupSettings();
      assert.equal(settings?.active_group_id, newGroupId);
      assert.equal(settings?.active_panel_message_id, null);

      const reloadedGift = await repos.gifts.getGroupGiftById(gift.id);
      assert.equal(reloadedGift?.source_chat_id, newGroupId);

      assert.equal(await repos.gifts.findGiftIdByMessage(GROUP_ID, 42), null);
      assert.equal(await repos.gifts.findGiftIdByMessage(newGroupId, 42), gift.id);
      assert.equal(await repos.gifts.findGiftIdByMessage(newGroupId, 43), gift.id);
      assert.equal((await repos.gifts.findBotCardMessage(gift.id, newGroupId))?.message_id, 43);
      // Unrelated chat message untouched
      assert.equal(await repos.gifts.findGiftIdByMessage(PARTNER_B, 99), gift.id);

      // Mismatched oldGroupId must fail loudly
      await assert.rejects(
        () => repos.settings.migrateGroupId(GROUP_ID, -100123456),
        /did not match active_group_id/,
      );
    } finally {
      handle.close();
    }
  });

  it('setActivePanelMessageId updates and clears active_panel_message_id and fails loudly if uninitialized', async () => {
    const handle = createTestDb();
    try {
      const repos = createRepositories(handle.db);
      await assert.rejects(
        () => repos.settings.setActivePanelMessageId(123),
        /has not been initialized/,
      );

      await repos.settings.ensureGroupSettings(GROUP_ID, 'MDL');
      assert.equal((await repos.settings.getGroupSettings())?.active_panel_message_id, null);

      await repos.settings.setActivePanelMessageId(555);
      assert.equal((await repos.settings.getGroupSettings())?.active_panel_message_id, 555);

      await repos.settings.setActivePanelMessageId(777);
      assert.equal((await repos.settings.getGroupSettings())?.active_panel_message_id, 777);

      await repos.settings.setActivePanelMessageId(null);
      assert.equal((await repos.settings.getGroupSettings())?.active_panel_message_id, null);
    } finally {
      handle.close();
    }
  });

  it('updateUserPrefs updates prefs_json, preserves it across upsertUser, and fails loudly for missing users', async () => {
    const handle = createTestDb();
    try {
      const repos = await setupCouple(handle);

      const updated = await repos.settings.updateUserPrefs(
        PARTNER_A,
        JSON.stringify({ language: 'ro', theme: 'dark' }),
      );
      assert.equal(updated.user_id, PARTNER_A);
      assert.deepEqual(JSON.parse(updated.prefs_json), { language: 'ro', theme: 'dark' });

      // Subsequent upsertUser must preserve prefs_json
      const afterUpsert = await repos.settings.upsertUser({
        userId: PARTNER_A,
        displayName: 'Alice Renamed',
      });
      assert.deepEqual(JSON.parse(afterUpsert.prefs_json), { language: 'ro', theme: 'dark' });

      // Partner B remains unaffected
      const partnerB = await repos.settings.getUserById(PARTNER_B);
      assert.equal(partnerB?.prefs_json, '{}');

      // Missing user fails loudly
      await assert.rejects(
        () => repos.settings.updateUserPrefs(999999, JSON.stringify({ language: 'ru' })),
        /does not exist/,
      );
    } finally {
      handle.close();
    }
  });
});

describe('SessionsRepository', () => {
  it('supports set, overwrite, get, lazy TTL expiry, delete, and purgeExpired', async () => {
    const handle = createTestDb();
    try {
      const repos = createRepositories(handle.db);
      const key = `edit:${GROUP_ID}:${PARTNER_A}`;
      const payload: ForceReplyEditSession = {
        kind: 'gift_edit',
        chatId: GROUP_ID,
        userId: PARTNER_A,
        giftId: 7,
        field: 'price',
        promptMessageId: 101,
        cardChatId: GROUP_ID,
        cardMessageId: 100,
      };

      assert.equal(await repos.sessions.get(key), null);

      await repos.sessions.set(key, payload, 600);
      const loaded = await repos.sessions.get<ForceReplyEditSession>(key);
      assert.deepEqual(loaded, payload);

      // Overwrite existing session
      const updatedPayload: ForceReplyEditSession = { ...payload, field: 'title' };
      await repos.sessions.set(key, updatedPayload, 600);
      assert.deepEqual(await repos.sessions.get<ForceReplyEditSession>(key), updatedPayload);

      // Expired session returns null and lazily deletes the row
      await repos.sessions.set('expired:lazy', { step: 1 }, -10);
      assert.equal(await repos.sessions.get('expired:lazy'), null);
      const lazyRow = handle.sqlite
        .prepare('SELECT session_key FROM bot_sessions WHERE session_key = ?')
        .get('expired:lazy');
      assert.equal(lazyRow, undefined);

      // purgeExpired removes only expired rows
      await repos.sessions.set('expired:bulk1', { a: 1 }, -5);
      await repos.sessions.set('expired:bulk2', { a: 2 }, 0);
      await repos.sessions.set('active:keep', { a: 3 }, 300);
      const purged = await repos.sessions.purgeExpired();
      assert.equal(purged, 2);
      assert.deepEqual(await repos.sessions.get('active:keep'), { a: 3 });

      // Explicit delete
      await repos.sessions.delete('active:keep');
      assert.equal(await repos.sessions.get('active:keep'), null);
    } finally {
      handle.close();
    }
  });
});

describe('GiftsRepository', () => {
  it('sorts by priority 1..4 ASC, newest, price_asc, price_desc and paginates with media hydration', async () => {
    const handle = createTestDb();
    try {
      const repos = await setupCouple(handle);

      const g4 = (
        await repos.gifts.createGroupGift({
          ownerType: 'user',
          ownerUserId: PARTNER_A,
          addedByUserId: PARTNER_A,
          title: 'Someday mug',
          priority: 4,
          priceMinor: 15000,
          currency: 'MDL',
        })
      ).gift;

      const g2 = (
        await repos.gifts.createGroupGift({
          ownerType: 'user',
          ownerUserId: PARTNER_B,
          addedByUserId: PARTNER_B,
          title: 'Headphones',
          priority: 2,
          priceMinor: null,
        })
      ).gift;

      const g1 = (
        await repos.gifts.createGroupGift({
          ownerType: 'shared',
          ownerUserId: null,
          addedByUserId: PARTNER_A,
          title: 'Espresso machine',
          priority: 1,
          priceMinor: 950000,
          currency: 'MDL',
          media: [
            { fileId: 'f1', fileUniqueId: 'u1', mediaType: 'photo', position: 0 },
            { fileId: 'f2', fileUniqueId: 'u2', mediaType: 'photo', position: 1 },
          ],
        })
      ).gift;

      const g3 = (
        await repos.gifts.createGroupGift({
          ownerType: 'user',
          ownerUserId: PARTNER_A,
          addedByUserId: PARTNER_A,
          title: 'Book',
          priority: 3,
          priceMinor: 25000,
          currency: 'MDL',
        })
      ).gift;

      // Priority sort: 1, 2, 3, 4
      const byPriority = await repos.gifts.listGroupGifts({ sort: 'priority', pageSize: 10 });
      assert.deepEqual(
        byPriority.items.map((g) => g.id),
        [g1.id, g2.id, g3.id, g4.id],
      );
      assert.equal(byPriority.items[0].media.length, 2);
      assert.equal(byPriority.items[0].media[0].file_id, 'f1');
      assert.equal(byPriority.items[0].media[1].file_id, 'f2');

      // Newest sort: id DESC when created_at ties
      const byNewest = await repos.gifts.listGroupGifts({ sort: 'newest', pageSize: 10 });
      assert.deepEqual(
        byNewest.items.map((g) => g.id),
        [g3.id, g1.id, g2.id, g4.id],
      );

      // Price ascending: priced items first, NULL last
      const byPriceAsc = await repos.gifts.listGroupGifts({ sort: 'price_asc', pageSize: 10 });
      assert.deepEqual(
        byPriceAsc.items.map((g) => g.id),
        [g4.id, g3.id, g1.id, g2.id],
      );

      // Price descending: highest priced first, NULL last
      const byPriceDesc = await repos.gifts.listGroupGifts({ sort: 'price_desc', pageSize: 10 });
      assert.deepEqual(
        byPriceDesc.items.map((g) => g.id),
        [g1.id, g3.id, g4.id, g2.id],
      );

      // Pagination (pageSize = 2 across 4 items -> 2 pages)
      const page1 = await repos.gifts.listGroupGifts({ sort: 'priority', page: 1, pageSize: 2 });
      assert.equal(page1.total, 4);
      assert.equal(page1.totalPages, 2);
      assert.equal(page1.page, 1);
      assert.deepEqual(
        page1.items.map((g) => g.id),
        [g1.id, g2.id],
      );

      const page2 = await repos.gifts.listGroupGifts({ sort: 'priority', page: 2, pageSize: 2 });
      assert.deepEqual(
        page2.items.map((g) => g.id),
        [g3.id, g4.id],
      );

      // Owner & priority filters
      const partnerAOnly = await repos.gifts.listGroupGifts({ owner: PARTNER_A });
      assert.deepEqual(
        partnerAOnly.items.map((g) => g.id),
        [g3.id, g4.id],
      );

      const sharedOnly = await repos.gifts.listGroupGifts({ owner: 'shared' });
      assert.deepEqual(
        sharedOnly.items.map((g) => g.id),
        [g1.id],
      );

      const p1Only = await repos.gifts.listGroupGifts({ priority: 1 });
      assert.deepEqual(
        p1Only.items.map((g) => g.id),
        [g1.id],
      );
    } finally {
      handle.close();
    }
  });

  it('coalesces multi-photo media_group_id albums atomically and upgrades placeholder title', async () => {
    const handle = createTestDb();
    try {
      const repos = await setupCouple(handle);
      const albumId = 'mg_album_987654';

      // Sibling 1 arrives first with no caption (placeholder title)
      const first = await repos.gifts.createGroupGift({
        ownerType: 'user',
        ownerUserId: PARTNER_A,
        addedByUserId: PARTNER_A,
        title: 'Photo gift',
        sourceChatId: GROUP_ID,
        sourceMessageId: 501,
        mediaGroupId: albumId,
        media: [{ fileId: 'photo_1', fileUniqueId: 'uniq_1', mediaType: 'photo' }],
      });
      assert.equal(first.created, true);
      assert.equal(first.gift.title, 'Photo gift');
      assert.equal(first.gift.media.length, 1);

      // Sibling 2 arrives with caption, URL, notes, price
      const second = await repos.gifts.createGroupGift({
        ownerType: 'user',
        ownerUserId: PARTNER_A,
        addedByUserId: PARTNER_A,
        title: 'Leather backpack',
        notes: 'Dark brown',
        url: 'https://shop.example/bag',
        normalizedUrl: 'https://shop.example/bag',
        priceMinor: 120000,
        currency: 'MDL',
        sourceChatId: GROUP_ID,
        sourceMessageId: 502,
        mediaGroupId: albumId,
        media: [{ fileId: 'photo_2', fileUniqueId: 'uniq_2', mediaType: 'photo' }],
      });
      assert.equal(second.created, false);
      assert.equal(second.gift.id, first.gift.id);
      assert.equal(second.gift.title, 'Leather backpack');
      assert.equal(second.gift.notes, 'Dark brown');
      assert.equal(second.gift.url, 'https://shop.example/bag');
      assert.equal(second.gift.price_minor, 120000);
      assert.equal(second.gift.media.length, 2);
      assert.deepEqual(
        second.gift.media.map((m) => m.file_unique_id),
        ['uniq_1', 'uniq_2'],
      );

      // Sibling 3 arrives with placeholder title & duplicate + new photo -> does NOT clobber title
      const third = await repos.gifts.createGroupGift({
        ownerType: 'user',
        ownerUserId: PARTNER_A,
        addedByUserId: PARTNER_A,
        title: 'Photo gift',
        sourceChatId: GROUP_ID,
        sourceMessageId: 503,
        mediaGroupId: albumId,
        media: [
          { fileId: 'photo_2_dup', fileUniqueId: 'uniq_2', mediaType: 'photo' },
          { fileId: 'photo_3', fileUniqueId: 'uniq_3', mediaType: 'photo' },
        ],
      });
      assert.equal(third.created, false);
      assert.equal(third.gift.id, first.gift.id);
      assert.equal(third.gift.title, 'Leather backpack');
      assert.deepEqual(
        third.gift.media.map((m) => m.file_unique_id),
        ['uniq_1', 'uniq_2', 'uniq_3'],
      );

      // All 3 source messages resolve back to the single coalesced gift
      assert.equal(await repos.gifts.findGiftIdByMessage(GROUP_ID, 501), first.gift.id);
      assert.equal(await repos.gifts.findGiftIdByMessage(GROUP_ID, 502), first.gift.id);
      assert.equal(await repos.gifts.findGiftIdByMessage(GROUP_ID, 503), first.gift.id);
    } finally {
      handle.close();
    }
  });

  it('tracks gift_messages, bot card lookup, updates, deletes, and never exposes secret gifts', async () => {
    const handle = createTestDb();
    try {
      const repos = await setupCouple(handle);

      const { gift } = await repos.gifts.createGroupGift({
        ownerType: 'user',
        ownerUserId: PARTNER_A,
        addedByUserId: PARTNER_A,
        title: 'Initial title',
        sourceChatId: GROUP_ID,
        sourceMessageId: 700,
      });

      await repos.gifts.recordGiftMessage(GROUP_ID, 701, gift.id, 'bot_card');
      assert.equal(await repos.gifts.findGiftIdByMessage(GROUP_ID, 700), gift.id);
      assert.equal(await repos.gifts.findGiftIdByMessage(GROUP_ID, 701), gift.id);
      const card = await repos.gifts.findBotCardMessage(gift.id, GROUP_ID);
      assert.equal(card?.message_id, 701);
      assert.equal(card?.role, 'bot_card');

      // Update group gift including switching owner to shared
      const updated = await repos.gifts.updateGroupGift(gift.id, {
        title: 'Updated title',
        priority: 1,
        ownerType: 'shared',
        priceMinor: 50000,
        currency: 'eur',
      });
      assert.equal(updated?.title, 'Updated title');
      assert.equal(updated?.priority, 1);
      assert.equal(updated?.owner_type, 'shared');
      assert.equal(updated?.owner_user_id, null);
      assert.equal(updated?.currency, 'EUR');

      // Insert a secret gift directly via SQL and confirm GiftsRepository NEVER reads/updates/deletes it
      const secretInsert = handle.sqlite
        .prepare(
          `INSERT INTO gifts (visibility, owner_type, owner_user_id, added_by_user_id, title)
           VALUES ('secret', 'user', ?, ?, 'Secret surprise')`,
        )
        .run(PARTNER_A, PARTNER_B);
      const secretId = Number(secretInsert.lastInsertRowid);

      assert.equal(await repos.gifts.getGroupGiftById(secretId), null);
      assert.equal(await repos.gifts.updateGroupGift(secretId, { title: 'Hacked' }), null);
      assert.equal(await repos.gifts.deleteGroupGift(secretId), false);

      const listed = await repos.gifts.listGroupGifts({ pageSize: 20 });
      assert.equal(listed.items.some((g) => g.id === secretId), false);

      // Delete group gift succeeds
      assert.equal(await repos.gifts.deleteGroupGift(gift.id), true);
      assert.equal(await repos.gifts.getGroupGiftById(gift.id), null);
      assert.equal(await repos.gifts.deleteGroupGift(gift.id), false);
    } finally {
      handle.close();
    }
  });

  it('supports creator-scoped secret gifts via *Visible* methods while hiding them from the partner', async () => {
    const handle = createTestDb();
    try {
      const repos = await setupCouple(handle);

      // Invalid secret gift inputs fail loudly
      await assert.rejects(
        () =>
          repos.gifts.createSecretGift({
            ownerType: 'shared',
            ownerUserId: null,
            addedByUserId: PARTNER_A,
            title: 'Invalid shared secret',
          }),
        /requires ownerType "user"/,
      );
      await assert.rejects(
        () =>
          repos.gifts.createSecretGift({
            ownerType: 'user',
            ownerUserId: PARTNER_A,
            addedByUserId: PARTNER_A,
            title: 'Invalid self secret',
          }),
        /differ from addedByUserId/,
      );

      // Partner A creates a secret gift idea for Partner B with external preview media
      const secretGift = await repos.gifts.createSecretGift({
        ownerType: 'user',
        ownerUserId: PARTNER_B,
        addedByUserId: PARTNER_A,
        title: 'Secret watch for Bob',
        priority: 1,
        priceMinor: 150_000,
        currency: 'MDL',
        media: [
          {
            fileId: 'ext:https://cdn.example/watch.jpg',
            fileUniqueId: 'ext:https://cdn.example/watch.jpg',
            mediaType: 'photo',
            position: 0,
          },
        ],
      });
      assert.equal(secretGift.visibility, 'secret');
      assert.equal(secretGift.media.length, 1);

      // Media resolves via getMediaById for secret gifts too
      const mediaRow = await repos.gifts.getMediaById(secretGift.media[0].id);
      assert.equal(mediaRow?.file_id, 'ext:https://cdn.example/watch.jpg');

      // Creator (Partner A) sees it in listVisibleGifts & getVisibleGiftById
      const listA = await repos.gifts.listVisibleGifts(PARTNER_A, { pageSize: 10 });
      assert.deepEqual(
        listA.items.map((g) => g.id),
        [secretGift.id],
      );
      assert.equal((await repos.gifts.getVisibleGiftById(PARTNER_A, secretGift.id))?.id, secretGift.id);

      // Partner B NEVER sees it in listVisibleGifts, getVisibleGiftById, updateVisibleGift, or deleteVisibleGift
      const listB = await repos.gifts.listVisibleGifts(PARTNER_B, { pageSize: 10 });
      assert.equal(listB.items.length, 0);
      assert.equal(await repos.gifts.getVisibleGiftById(PARTNER_B, secretGift.id), null);
      assert.equal(
        await repos.gifts.updateVisibleGift(PARTNER_B, secretGift.id, { title: 'Peek' }),
        null,
      );
      assert.equal(await repos.gifts.deleteVisibleGift(PARTNER_B, secretGift.id), false);

      // Creator can update title/notes, but cannot switch owner to self or shared
      const updated = await repos.gifts.updateVisibleGift(PARTNER_A, secretGift.id, {
        title: 'Updated secret watch',
      });
      assert.equal(updated?.title, 'Updated secret watch');

      await assert.rejects(
        () =>
          repos.gifts.updateVisibleGift(PARTNER_A, secretGift.id, {
            ownerType: 'shared',
          }),
        /cannot switch to creator or shared/,
      );
      await assert.rejects(
        () =>
          repos.gifts.updateVisibleGift(PARTNER_A, secretGift.id, {
            ownerType: 'user',
            ownerUserId: PARTNER_A,
          }),
        /cannot switch to creator or shared/,
      );

      // Creator can delete it
      assert.equal(await repos.gifts.deleteVisibleGift(PARTNER_A, secretGift.id), true);
      assert.equal(await repos.gifts.getVisibleGiftById(PARTNER_A, secretGift.id), null);
    } finally {
      handle.close();
    }
  });
});

describe('ClaimsRepository & Spoiler Isolation', () => {
  it('blocks users from seeing or mutating claims on their own gifts while allowing partner and shared gifts', async () => {
    const handle = createTestDb();
    try {
      const repos = await setupCouple(handle);

      const giftForA = (
        await repos.gifts.createGroupGift({
          ownerType: 'user',
          ownerUserId: PARTNER_A,
          addedByUserId: PARTNER_A,
          title: 'Alice wish',
          priority: 1,
        })
      ).gift;

      const giftForB = (
        await repos.gifts.createGroupGift({
          ownerType: 'user',
          ownerUserId: PARTNER_B,
          addedByUserId: PARTNER_B,
          title: 'Bob wish',
          priority: 2,
        })
      ).gift;

      const sharedGift = (
        await repos.gifts.createGroupGift({
          ownerType: 'shared',
          ownerUserId: null,
          addedByUserId: PARTNER_A,
          title: 'Couple waffle maker',
          priority: 1,
        })
      ).gift;

      // Partner B claims Partner A's gift and attaches a secret note
      const claimByB = await repos.claims.claimGift(PARTNER_B, giftForA.id);
      assert.equal(claimByB.ok, true);
      if (claimByB.ok) {
        assert.equal(claimByB.gift.claim?.claimed_by_user_id, PARTNER_B);
        assert.equal(claimByB.gift.claim?.state, 'claimed');
      }
      const noteByB = await repos.claims.setSecretNote(
        PARTNER_B,
        giftForA.id,
        'Hidden in trunk, paid 400 MDL',
      );
      assert.equal(noteByB?.secret_note, 'Hidden in trunk, paid 400 MDL');

      // STRICT SPOILER INVARIANT: Partner A CANNOT see or mutate Partner A's own gift via claims!
      assert.equal(await repos.claims.getDmGiftById(PARTNER_A, giftForA.id), null);
      assert.deepEqual(await repos.claims.claimGift(PARTNER_A, giftForA.id), {
        ok: false,
        reason: 'not_found_or_forbidden',
      });
      assert.deepEqual(await repos.claims.markPurchased(PARTNER_A, giftForA.id), {
        ok: false,
        reason: 'not_found_or_forbidden',
      });
      assert.equal(await repos.claims.releaseClaim(PARTNER_A, giftForA.id), false);
      assert.equal(await repos.claims.setSecretNote(PARTNER_A, giftForA.id, 'peek'), null);
      assert.equal(await repos.claims.markGiven(PARTNER_A, giftForA.id, null), null);

      // Partner A shoppable list includes Bob's gift AND Shared gift (NULL owner_user_id), NEVER Alice's gift
      const shopForA = await repos.claims.listShoppableGifts(PARTNER_A, { pageSize: 10 });
      assert.deepEqual(
        shopForA.items.map((g) => g.id),
        [sharedGift.id, giftForB.id],
      );

      // Owner filters in DM shop
      const partnerOnlyForA = await repos.claims.listShoppableGifts(PARTNER_A, {
        owner: 'partner',
      });
      assert.deepEqual(
        partnerOnlyForA.items.map((g) => g.id),
        [giftForB.id],
      );

      const sharedOnlyForA = await repos.claims.listShoppableGifts(PARTNER_A, {
        owner: 'shared',
      });
      assert.deepEqual(
        sharedOnlyForA.items.map((g) => g.id),
        [sharedGift.id],
      );

      // Partner A claims Shared gift & Partner B's gift
      const claimSharedA = await repos.claims.claimGift(PARTNER_A, sharedGift.id);
      assert.equal(claimSharedA.ok, true);
      // Idempotent re-claim by Partner A succeeds
      const reClaimSharedA = await repos.claims.claimGift(PARTNER_A, sharedGift.id);
      assert.equal(reClaimSharedA.ok, true);

      // Partner A adds secret note on shared gift -> Partner B cannot read it or hijack claim
      await repos.claims.setSecretNote(PARTNER_A, sharedGift.id, 'Bought on sale at MallDova');
      const sharedSeenByB = await repos.claims.getDmGiftById(PARTNER_B, sharedGift.id);
      assert.equal(sharedSeenByB?.claim?.claimed_by_user_id, PARTNER_A);
      assert.equal(sharedSeenByB?.claim?.secret_note, null);
      assert.deepEqual(await repos.claims.claimGift(PARTNER_B, sharedGift.id), {
        ok: false,
        reason: 'already_claimed_by_other',
      });
      assert.deepEqual(await repos.claims.markPurchased(PARTNER_B, sharedGift.id), {
        ok: false,
        reason: 'already_claimed_by_other',
      });
      assert.equal(await repos.claims.releaseClaim(PARTNER_B, sharedGift.id), false);

      // Direct markPurchased on unclaimed gift creates purchased claim
      const directPurchase = await repos.claims.markPurchased(PARTNER_A, giftForB.id);
      assert.equal(directPurchase.ok, true);
      if (directPurchase.ok) {
        assert.equal(directPurchase.gift.claim?.state, 'purchased');
        assert.ok(directPurchase.gift.claim?.purchased_at !== null);
      }

      // listClaimedByUser returns active claims for Partner A ordered by priority ASC
      const claimedByA = await repos.claims.listClaimedByUser(PARTNER_A);
      assert.deepEqual(
        claimedByA.map((g) => g.id),
        [sharedGift.id, giftForB.id],
      );

      // Release claim on shared gift frees it for Partner B
      assert.equal(await repos.claims.releaseClaim(PARTNER_A, sharedGift.id), true);
      const claimSharedB = await repos.claims.claimGift(PARTNER_B, sharedGift.id);
      assert.equal(claimSharedB.ok, true);
    } finally {
      handle.close();
    }
  });

  it('markGiven never copies gift_claims.secret_note into gifts.reaction_note', async () => {
    const handle = createTestDb();
    try {
      const repos = await setupCouple(handle);

      const { gift } = await repos.gifts.createGroupGift({
        ownerType: 'user',
        ownerUserId: PARTNER_A,
        addedByUserId: PARTNER_A,
        title: 'Silk scarf',
      });

      await repos.claims.claimGift(PARTNER_B, gift.id);
      await repos.claims.markPurchased(PARTNER_B, gift.id);
      await repos.claims.setSecretNote(
        PARTNER_B,
        gift.id,
        'TOP SECRET: bought with 40% coupon, hidden behind books',
      );

      // Mark given with NO reactionNote -> reaction_note MUST be null, NOT secret_note
      const given = await repos.claims.markGiven(PARTNER_B, gift.id);
      assert.ok(given !== null);
      assert.equal(given.status, 'gifted');
      assert.equal(given.gifted_by_user_id, PARTNER_B);
      assert.ok(given.gifted_at !== null);
      assert.equal(given.reaction_note, null);

      // Verify group-visible gift record has NULL reaction_note
      const groupRecord = await repos.gifts.getGroupGiftById(gift.id);
      assert.equal(groupRecord?.status, 'gifted');
      assert.equal(groupRecord?.reaction_note, null);

      // Further claim mutations on a gifted item return not_active
      assert.deepEqual(await repos.claims.claimGift(PARTNER_B, gift.id), {
        ok: false,
        reason: 'not_active',
      });
      assert.deepEqual(await repos.claims.markPurchased(PARTNER_B, gift.id), {
        ok: false,
        reason: 'not_active',
      });
      assert.equal(await repos.claims.markGiven(PARTNER_B, gift.id), null);

      // Explicit reactionNote IS stored verbatim when supplied
      const { gift: gift2 } = await repos.gifts.createGroupGift({
        ownerType: 'user',
        ownerUserId: PARTNER_A,
        addedByUserId: PARTNER_A,
        title: 'Board game',
      });
      await repos.claims.claimGift(PARTNER_B, gift2.id);
      await repos.claims.setSecretNote(PARTNER_B, gift2.id, 'Never leak this');
      const given2 = await repos.claims.markGiven(PARTNER_B, gift2.id, 'Loved it on birthday!');
      assert.equal(given2?.reaction_note, 'Loved it on birthday!');
      assert.equal(
        (await repos.gifts.getGroupGiftById(gift2.id))?.reaction_note,
        'Loved it on birthday!',
      );
    } finally {
      handle.close();
    }
  });

  it('restricts secret-visibility gifts strictly to added_by_user_id', async () => {
    const handle = createTestDb();
    try {
      const repos = await setupCouple(handle);

      const secretInsert = handle.sqlite
        .prepare(
          `INSERT INTO gifts (visibility, owner_type, owner_user_id, added_by_user_id, title)
           VALUES ('secret', 'user', ?, ?, 'Anniversary surprise')`,
        )
        .run(PARTNER_A, PARTNER_B);
      const secretId = Number(secretInsert.lastInsertRowid);

      // Creator (Partner B) can view and claim it
      assert.equal((await repos.claims.getDmGiftById(PARTNER_B, secretId))?.id, secretId);
      const claimRes = await repos.claims.claimGift(PARTNER_B, secretId);
      assert.equal(claimRes.ok, true);

      // Target (Partner A) cannot view or touch it
      assert.equal(await repos.claims.getDmGiftById(PARTNER_A, secretId), null);
      const shopA = await repos.claims.listShoppableGifts(PARTNER_A);
      assert.equal(shopA.items.some((g) => g.id === secretId), false);
    } finally {
      handle.close();
    }
  });
});

describe('EphemeralRepository & 0002_ephemeral_and_panel migration', () => {
  it('applies 0002 migration index and supports schedule, reschedule, listExpired, cancel, and remove', async () => {
    const handle = createTestDb();
    try {
      const repos = createRepositories(handle.db);

      const indexRow = handle.sqlite
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_ephemeral_delete_after'`,
        )
        .get() as { name: string } | undefined;
      assert.equal(indexRow?.name, 'idx_ephemeral_delete_after');

      // Schedule expired and future messages
      await repos.ephemeral.schedule(GROUP_ID, 10, -30);
      await repos.ephemeral.schedule(GROUP_ID, 11, -10);
      await repos.ephemeral.schedule(GROUP_ID, 12, 0);
      await repos.ephemeral.schedule(GROUP_ID, 13, 300);

      // listExpired returns only expired rows ordered oldest delete_after first
      const expiredAll = await repos.ephemeral.listExpired();
      assert.deepEqual(
        expiredAll.map((r) => r.message_id),
        [10, 11, 12],
      );
      assert.equal(expiredAll[0].chat_id, GROUP_ID);

      // Respects limit parameter
      const expiredLimited = await repos.ephemeral.listExpired(2);
      assert.deepEqual(
        expiredLimited.map((r) => r.message_id),
        [10, 11],
      );

      // Rescheduling an existing (chat_id, message_id) updates delete_after via ON CONFLICT
      await repos.ephemeral.schedule(GROUP_ID, 10, 600);
      const afterReschedule = await repos.ephemeral.listExpired();
      assert.deepEqual(
        afterReschedule.map((r) => r.message_id),
        [11, 12],
      );

      // cancel deletes entry so it no longer appears
      await repos.ephemeral.cancel(GROUP_ID, 11);
      const afterCancel = await repos.ephemeral.listExpired();
      assert.deepEqual(
        afterCancel.map((r) => r.message_id),
        [12],
      );

      // remove deletes entry
      await repos.ephemeral.remove(GROUP_ID, 12);
      const afterRemove = await repos.ephemeral.listExpired();
      assert.deepEqual(afterRemove, []);
    } finally {
      handle.close();
    }
  });
});
