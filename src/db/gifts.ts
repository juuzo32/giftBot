import type {
  CreateGroupGiftInput,
  CreateGroupGiftResult,
  CreateSecretGiftInput,
  GiftMediaRow,
  GiftMessageRole,
  GiftMessageRow,
  GiftRow,
  GiftsRepository,
  GiftWithMedia,
  ListGroupGiftsQuery,
  ListSortMode,
  NewGiftMediaInput,
  PaginatedResult,
  UpdateGroupGiftInput,
} from '../types.ts';

const GIFT_COLUMNS = `
  id, visibility, owner_type, owner_user_id, added_by_user_id,
  title, notes, priority, price_minor, currency,
  url, normalized_url, url_meta_status,
  source_chat_id, source_message_id, media_group_id,
  status, gifted_by_user_id, gifted_occasion_tag_id, reaction_note,
  created_at, updated_at, gifted_at
`;

const MEDIA_COLUMNS = 'id, gift_id, file_id, file_unique_id, media_type, position';

const VISIBLE_TO_REQUESTER_SQL =
  "(visibility = 'group' OR (visibility = 'secret' AND added_by_user_id = ?))";

const PLACEHOLDER_TITLE = 'photo gift';

function assertSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`${name} must be a safe integer, got: ${String(value)}`);
  }
}

function normalizeOptionalCurrency(currency: string | null | undefined): string | null {
  if (currency === undefined || currency === null) {
    return null;
  }
  const normalized = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalized)) {
    throw new Error(`Invalid ISO 4217 currency code: "${currency}"`);
  }
  return normalized;
}

function isPlaceholderTitle(title: string): boolean {
  const trimmed = title.trim().toLowerCase();
  return trimmed.length === 0 || trimmed === PLACEHOLDER_TITLE;
}

function resolveSortClause(sort: ListSortMode): string {
  switch (sort) {
    case 'priority':
      return 'priority ASC, created_at DESC, id DESC';
    case 'newest':
      return 'created_at DESC, id DESC';
    case 'price_asc':
      return 'price_minor IS NULL ASC, price_minor ASC, priority ASC, id DESC';
    case 'price_desc':
      return 'price_minor IS NULL ASC, price_minor DESC, priority ASC, id DESC';
    default: {
      const exhaustive: never = sort;
      throw new Error(`Unsupported sort mode: ${String(exhaustive)}`);
    }
  }
}

async function fetchMediaMap(
  db: D1Database,
  giftIds: ReadonlyArray<number>,
): Promise<Map<number, GiftMediaRow[]>> {
  const mediaByGift = new Map<number, GiftMediaRow[]>();
  if (giftIds.length === 0) {
    return mediaByGift;
  }

  const placeholders = giftIds.map(() => '?').join(', ');
  const res = await db
    .prepare(
      `SELECT ${MEDIA_COLUMNS}
       FROM gift_media
       WHERE gift_id IN (${placeholders})
       ORDER BY gift_id ASC, position ASC, id ASC`,
    )
    .bind(...giftIds)
    .all<GiftMediaRow>();

  for (const row of res.results) {
    const existing = mediaByGift.get(row.gift_id);
    if (existing === undefined) {
      mediaByGift.set(row.gift_id, [row]);
    } else {
      existing.push(row);
    }
  }
  return mediaByGift;
}

async function hydrateGifts(
  db: D1Database,
  rows: ReadonlyArray<GiftRow>,
): Promise<GiftWithMedia[]> {
  if (rows.length === 0) {
    return [];
  }
  const mediaMap = await fetchMediaMap(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => ({
    ...row,
    media: mediaMap.get(row.id) ?? [],
  }));
}

export function createGiftsRepository(db: D1Database): GiftsRepository {
  async function attachMediaInternal(
    giftId: number,
    media: ReadonlyArray<NewGiftMediaInput>,
  ): Promise<GiftMediaRow[]> {
    if (media.length > 0) {
      const maxPosRow = await db
        .prepare('SELECT COALESCE(MAX(position), -1) AS max_pos FROM gift_media WHERE gift_id = ?')
        .bind(giftId)
        .first<{ max_pos: number }>();

      let nextPosition = (maxPosRow?.max_pos ?? -1) + 1;

      const statements = media.map((item) => {
        const position = item.position !== undefined ? item.position : nextPosition++;
        return db
          .prepare(
            `INSERT OR IGNORE INTO gift_media (gift_id, file_id, file_unique_id, media_type, position)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .bind(giftId, item.fileId, item.fileUniqueId, item.mediaType, position);
      });

      await db.batch(statements);
    }

    const res = await db
      .prepare(
        `SELECT ${MEDIA_COLUMNS}
         FROM gift_media
         WHERE gift_id = ?
         ORDER BY position ASC, id ASC`,
      )
      .bind(giftId)
      .all<GiftMediaRow>();
    return res.results;
  }

  async function recordGiftMessage(
    chatId: number,
    messageId: number,
    giftId: number,
    role: GiftMessageRole,
  ): Promise<void> {
    assertSafeInteger(chatId, 'chatId');
    assertSafeInteger(messageId, 'messageId');
    assertSafeInteger(giftId, 'giftId');

    await db
      .prepare(
        `INSERT OR IGNORE INTO gift_messages (chat_id, message_id, gift_id, role)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(chatId, messageId, giftId, role)
      .run();
  }

  async function getGroupGiftById(giftId: number): Promise<GiftWithMedia | null> {
    assertSafeInteger(giftId, 'giftId');

    const row = await db
      .prepare(
        `SELECT ${GIFT_COLUMNS}
         FROM gifts
         WHERE id = ? AND visibility = 'group'`,
      )
      .bind(giftId)
      .first<GiftRow>();

    if (row === null) {
      return null;
    }

    const mediaRes = await db
      .prepare(
        `SELECT ${MEDIA_COLUMNS}
         FROM gift_media
         WHERE gift_id = ?
         ORDER BY position ASC, id ASC`,
      )
      .bind(giftId)
      .all<GiftMediaRow>();

    return {
      ...row,
      media: mediaRes.results,
    };
  }

  async function getVisibleGiftById(
    requesterUserId: number,
    giftId: number,
  ): Promise<GiftWithMedia | null> {
    assertSafeInteger(requesterUserId, 'requesterUserId');
    assertSafeInteger(giftId, 'giftId');

    const row = await db
      .prepare(
        `SELECT ${GIFT_COLUMNS}
         FROM gifts
         WHERE id = ? AND ${VISIBLE_TO_REQUESTER_SQL}`,
      )
      .bind(giftId, requesterUserId)
      .first<GiftRow>();

    if (row === null) {
      return null;
    }

    const mediaRes = await db
      .prepare(
        `SELECT ${MEDIA_COLUMNS}
         FROM gift_media
         WHERE gift_id = ?
         ORDER BY position ASC, id ASC`,
      )
      .bind(giftId)
      .all<GiftMediaRow>();

    return {
      ...row,
      media: mediaRes.results,
    };
  }

  async function createSecretGift(input: CreateSecretGiftInput): Promise<GiftWithMedia> {
    if (input.ownerType !== 'user' || input.ownerUserId === null) {
      throw new Error(
        'createSecretGift requires ownerType "user" and a non-null partner ownerUserId',
      );
    }
    assertSafeInteger(input.ownerUserId, 'ownerUserId');
    assertSafeInteger(input.addedByUserId, 'addedByUserId');
    if (input.ownerUserId === input.addedByUserId) {
      throw new Error('createSecretGift requires ownerUserId to differ from addedByUserId');
    }

    const priority = input.priority ?? 3;
    const notes = input.notes ?? null;
    const priceMinor = input.priceMinor ?? null;
    const currency = normalizeOptionalCurrency(input.currency);
    const url = input.url ?? null;
    const normalizedUrl = input.normalizedUrl ?? null;
    const media = input.media ?? [];

    const insertResult = await db
      .prepare(
        `INSERT INTO gifts (
           visibility, owner_type, owner_user_id, added_by_user_id,
           title, notes, priority, price_minor, currency,
           url, normalized_url
         ) VALUES (
           'secret', 'user', ?, ?,
           ?, ?, ?, ?, ?,
           ?, ?
         )`,
      )
      .bind(
        input.ownerUserId,
        input.addedByUserId,
        input.title,
        notes,
        priority,
        priceMinor,
        currency,
        url,
        normalizedUrl,
      )
      .run();

    const giftId = Number(insertResult.meta.last_row_id);
    if (!Number.isSafeInteger(giftId) || giftId <= 0) {
      throw new Error('Failed to obtain inserted secret gift ID from D1');
    }

    if (media.length > 0) {
      await attachMediaInternal(giftId, media);
    }

    const gift = await getVisibleGiftById(input.addedByUserId, giftId);
    if (gift === null) {
      throw new Error(`Failed to reload newly created secret gift ${giftId}`);
    }
    return gift;
  }

  async function createGroupGift(input: CreateGroupGiftInput): Promise<CreateGroupGiftResult> {
    if (input.ownerType === 'user') {
      if (input.ownerUserId === null) {
        throw new Error('createGroupGift requires non-null ownerUserId when ownerType is "user"');
      }
      assertSafeInteger(input.ownerUserId, 'ownerUserId');
    } else if (input.ownerUserId !== null) {
      throw new Error('createGroupGift requires null ownerUserId when ownerType is "shared"');
    }

    assertSafeInteger(input.addedByUserId, 'addedByUserId');

    const priority = input.priority ?? 3;
    const notes = input.notes ?? null;
    const priceMinor = input.priceMinor ?? null;
    const currency = normalizeOptionalCurrency(input.currency);
    const url = input.url ?? null;
    const normalizedUrl = input.normalizedUrl ?? null;
    const sourceChatId = input.sourceChatId ?? null;
    const sourceMessageId = input.sourceMessageId ?? null;
    const mediaGroupId =
      input.mediaGroupId !== undefined && input.mediaGroupId !== null && input.mediaGroupId.length > 0
        ? input.mediaGroupId
        : null;
    const media = input.media ?? [];

    let giftId: number;
    let created: boolean;

    if (mediaGroupId !== null && sourceChatId !== null) {
      const insertResult = await db
        .prepare(
          `INSERT OR IGNORE INTO gifts (
             visibility, owner_type, owner_user_id, added_by_user_id,
             title, notes, priority, price_minor, currency,
             url, normalized_url,
             source_chat_id, source_message_id, media_group_id
           ) VALUES (
             'group', ?, ?, ?,
             ?, ?, ?, ?, ?,
             ?, ?,
             ?, ?, ?
           )`,
        )
        .bind(
          input.ownerType,
          input.ownerUserId,
          input.addedByUserId,
          input.title,
          notes,
          priority,
          priceMinor,
          currency,
          url,
          normalizedUrl,
          sourceChatId,
          sourceMessageId,
          mediaGroupId,
        )
        .run();

      created = insertResult.meta.changes === 1;

      const existing = await db
        .prepare(
          `SELECT ${GIFT_COLUMNS}
           FROM gifts
           WHERE visibility = 'group' AND source_chat_id = ? AND media_group_id = ?`,
        )
        .bind(sourceChatId, mediaGroupId)
        .first<GiftRow>();

      if (existing === null) {
        throw new Error(
          `Failed to resolve coalesced group gift for source_chat_id=${sourceChatId}, media_group_id=${mediaGroupId}`,
        );
      }

      giftId = existing.id;

      if (!created && isPlaceholderTitle(existing.title)) {
        const nextTitle = !isPlaceholderTitle(input.title) ? input.title : existing.title;
        const nextNotes = existing.notes ?? notes;
        const nextUrl = existing.url ?? url;
        const nextNormalizedUrl = existing.normalized_url ?? normalizedUrl;
        const nextPriceMinor = existing.price_minor ?? priceMinor;
        const nextCurrency = existing.currency ?? currency;

        const hasMeaningfulUpdate =
          nextTitle !== existing.title ||
          nextNotes !== existing.notes ||
          nextUrl !== existing.url ||
          nextNormalizedUrl !== existing.normalized_url ||
          nextPriceMinor !== existing.price_minor ||
          nextCurrency !== existing.currency;

        if (hasMeaningfulUpdate) {
          await db
            .prepare(
              `UPDATE gifts
               SET title = ?,
                   notes = ?,
                   url = ?,
                   normalized_url = ?,
                   price_minor = ?,
                   currency = ?,
                   updated_at = datetime('now')
               WHERE id = ? AND visibility = 'group'`,
            )
            .bind(
              nextTitle,
              nextNotes,
              nextUrl,
              nextNormalizedUrl,
              nextPriceMinor,
              nextCurrency,
              giftId,
            )
            .run();
        }
      }
    } else {
      const insertResult = await db
        .prepare(
          `INSERT INTO gifts (
             visibility, owner_type, owner_user_id, added_by_user_id,
             title, notes, priority, price_minor, currency,
             url, normalized_url,
             source_chat_id, source_message_id, media_group_id
           ) VALUES (
             'group', ?, ?, ?,
             ?, ?, ?, ?, ?,
             ?, ?,
             ?, ?, ?
           )`,
        )
        .bind(
          input.ownerType,
          input.ownerUserId,
          input.addedByUserId,
          input.title,
          notes,
          priority,
          priceMinor,
          currency,
          url,
          normalizedUrl,
          sourceChatId,
          sourceMessageId,
          mediaGroupId,
        )
        .run();

      giftId = Number(insertResult.meta.last_row_id);
      if (!Number.isSafeInteger(giftId) || giftId <= 0) {
        throw new Error('Failed to obtain inserted gift ID from D1');
      }
      created = true;
    }

    if (media.length > 0) {
      await attachMediaInternal(giftId, media);
    }

    if (sourceChatId !== null && sourceMessageId !== null) {
      await recordGiftMessage(sourceChatId, sourceMessageId, giftId, 'source');
    }

    const gift = await getGroupGiftById(giftId);
    if (gift === null) {
      throw new Error(`Failed to reload newly created group gift ${giftId}`);
    }

    return { gift, created };
  }

  async function listGroupGifts(
    query?: ListGroupGiftsQuery,
  ): Promise<PaginatedResult<GiftWithMedia>> {
    const status = query?.status ?? 'active';
    const owner = query?.owner ?? 'all';
    const priority = query?.priority ?? null;
    const sort = query?.sort ?? 'priority';
    const page = Math.max(1, Math.trunc(query?.page ?? 1));
    const pageSize = Math.max(1, Math.trunc(query?.pageSize ?? 5));

    const whereClauses: string[] = ["visibility = 'group'", 'status = ?'];
    const whereParams: unknown[] = [status];

    if (owner === 'shared') {
      whereClauses.push("owner_type = 'shared'");
    } else if (typeof owner === 'number') {
      assertSafeInteger(owner, 'query.owner');
      whereClauses.push("owner_type = 'user' AND owner_user_id = ?");
      whereParams.push(owner);
    }

    if (priority !== null) {
      whereClauses.push('priority = ?');
      whereParams.push(priority);
    }

    const whereSql = whereClauses.join(' AND ');
    const orderBySql = resolveSortClause(sort);

    const countRow = await db
      .prepare(`SELECT COUNT(*) AS total FROM gifts WHERE ${whereSql}`)
      .bind(...whereParams)
      .first<{ total: number }>();

    if (countRow === null) {
      throw new Error('Failed to count group gifts');
    }

    const total = Number(countRow.total);
    const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
    const offset = (page - 1) * pageSize;

    const rowsRes = await db
      .prepare(
        `SELECT ${GIFT_COLUMNS}
         FROM gifts
         WHERE ${whereSql}
         ORDER BY ${orderBySql}
         LIMIT ? OFFSET ?`,
      )
      .bind(...whereParams, pageSize, offset)
      .all<GiftRow>();

    const items = await hydrateGifts(db, rowsRes.results);

    return {
      items,
      total,
      page,
      pageSize,
      totalPages,
    };
  }

  async function listVisibleGifts(
    requesterUserId: number,
    query?: ListGroupGiftsQuery,
  ): Promise<PaginatedResult<GiftWithMedia>> {
    assertSafeInteger(requesterUserId, 'requesterUserId');

    const status = query?.status ?? 'active';
    const owner = query?.owner ?? 'all';
    const priority = query?.priority ?? null;
    const sort = query?.sort ?? 'priority';
    const page = Math.max(1, Math.trunc(query?.page ?? 1));
    const pageSize = Math.max(1, Math.trunc(query?.pageSize ?? 5));

    const whereClauses: string[] = [VISIBLE_TO_REQUESTER_SQL, 'status = ?'];
    const whereParams: unknown[] = [requesterUserId, status];

    if (owner === 'shared') {
      whereClauses.push("owner_type = 'shared'");
    } else if (typeof owner === 'number') {
      assertSafeInteger(owner, 'query.owner');
      whereClauses.push("owner_type = 'user' AND owner_user_id = ?");
      whereParams.push(owner);
    }

    if (priority !== null) {
      whereClauses.push('priority = ?');
      whereParams.push(priority);
    }

    const whereSql = whereClauses.join(' AND ');
    const orderBySql = resolveSortClause(sort);

    const countRow = await db
      .prepare(`SELECT COUNT(*) AS total FROM gifts WHERE ${whereSql}`)
      .bind(...whereParams)
      .first<{ total: number }>();

    if (countRow === null) {
      throw new Error('Failed to count visible gifts');
    }

    const total = Number(countRow.total);
    const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
    const offset = (page - 1) * pageSize;

    const rowsRes = await db
      .prepare(
        `SELECT ${GIFT_COLUMNS}
         FROM gifts
         WHERE ${whereSql}
         ORDER BY ${orderBySql}
         LIMIT ? OFFSET ?`,
      )
      .bind(...whereParams, pageSize, offset)
      .all<GiftRow>();

    const items = await hydrateGifts(db, rowsRes.results);

    return {
      items,
      total,
      page,
      pageSize,
      totalPages,
    };
  }

  async function updateGroupGift(
    giftId: number,
    patch: UpdateGroupGiftInput,
  ): Promise<GiftWithMedia | null> {
    assertSafeInteger(giftId, 'giftId');

    const clauses: string[] = [];
    const params: unknown[] = [];

    if (patch.ownerType !== undefined) {
      clauses.push('owner_type = ?');
      params.push(patch.ownerType);
      if (patch.ownerType === 'shared' && patch.ownerUserId === undefined) {
        clauses.push('owner_user_id = ?');
        params.push(null);
      }
    }
    if (patch.ownerUserId !== undefined) {
      if (patch.ownerUserId !== null) {
        assertSafeInteger(patch.ownerUserId, 'patch.ownerUserId');
      }
      clauses.push('owner_user_id = ?');
      params.push(patch.ownerUserId);
    }
    if (patch.title !== undefined) {
      clauses.push('title = ?');
      params.push(patch.title);
    }
    if (patch.notes !== undefined) {
      clauses.push('notes = ?');
      params.push(patch.notes);
    }
    if (patch.priority !== undefined) {
      clauses.push('priority = ?');
      params.push(patch.priority);
    }
    if (patch.priceMinor !== undefined) {
      clauses.push('price_minor = ?');
      params.push(patch.priceMinor);
    }
    if (patch.currency !== undefined) {
      clauses.push('currency = ?');
      params.push(normalizeOptionalCurrency(patch.currency));
    }
    if (patch.url !== undefined) {
      clauses.push('url = ?');
      params.push(patch.url);
    }
    if (patch.normalizedUrl !== undefined) {
      clauses.push('normalized_url = ?');
      params.push(patch.normalizedUrl);
    }

    if (clauses.length === 0) {
      return getGroupGiftById(giftId);
    }

    const result = await db
      .prepare(
        `UPDATE gifts
         SET ${clauses.join(', ')}, updated_at = datetime('now')
         WHERE id = ? AND visibility = 'group'`,
      )
      .bind(...params, giftId)
      .run();

    if (result.meta.changes === 0) {
      return null;
    }

    return getGroupGiftById(giftId);
  }

  async function updateVisibleGift(
    requesterUserId: number,
    giftId: number,
    patch: UpdateGroupGiftInput,
  ): Promise<GiftWithMedia | null> {
    assertSafeInteger(requesterUserId, 'requesterUserId');
    assertSafeInteger(giftId, 'giftId');

    const existing = await getVisibleGiftById(requesterUserId, giftId);
    if (existing === null) {
      return null;
    }

    if (existing.visibility === 'secret') {
      const nextOwnerType = patch.ownerType ?? existing.owner_type;
      const nextOwnerUserId =
        patch.ownerUserId !== undefined
          ? patch.ownerUserId
          : patch.ownerType === 'shared'
            ? null
            : existing.owner_user_id;
      if (
        nextOwnerType !== 'user' ||
        nextOwnerUserId === null ||
        nextOwnerUserId === existing.added_by_user_id
      ) {
        throw new Error('Secret gift owner must remain the partner (cannot switch to creator or shared)');
      }
    }

    const clauses: string[] = [];
    const params: unknown[] = [];

    if (patch.ownerType !== undefined) {
      clauses.push('owner_type = ?');
      params.push(patch.ownerType);
      if (patch.ownerType === 'shared' && patch.ownerUserId === undefined) {
        clauses.push('owner_user_id = ?');
        params.push(null);
      }
    }
    if (patch.ownerUserId !== undefined) {
      if (patch.ownerUserId !== null) {
        assertSafeInteger(patch.ownerUserId, 'patch.ownerUserId');
      }
      clauses.push('owner_user_id = ?');
      params.push(patch.ownerUserId);
    }
    if (patch.title !== undefined) {
      clauses.push('title = ?');
      params.push(patch.title);
    }
    if (patch.notes !== undefined) {
      clauses.push('notes = ?');
      params.push(patch.notes);
    }
    if (patch.priority !== undefined) {
      clauses.push('priority = ?');
      params.push(patch.priority);
    }
    if (patch.priceMinor !== undefined) {
      clauses.push('price_minor = ?');
      params.push(patch.priceMinor);
    }
    if (patch.currency !== undefined) {
      clauses.push('currency = ?');
      params.push(normalizeOptionalCurrency(patch.currency));
    }
    if (patch.url !== undefined) {
      clauses.push('url = ?');
      params.push(patch.url);
    }
    if (patch.normalizedUrl !== undefined) {
      clauses.push('normalized_url = ?');
      params.push(patch.normalizedUrl);
    }

    if (clauses.length === 0) {
      return existing;
    }

    const result = await db
      .prepare(
        `UPDATE gifts
         SET ${clauses.join(', ')}, updated_at = datetime('now')
         WHERE id = ? AND ${VISIBLE_TO_REQUESTER_SQL}`,
      )
      .bind(...params, giftId, requesterUserId)
      .run();

    if (result.meta.changes === 0) {
      return null;
    }

    return getVisibleGiftById(requesterUserId, giftId);
  }

  async function deleteGroupGift(giftId: number): Promise<boolean> {
    assertSafeInteger(giftId, 'giftId');

    const result = await db
      .prepare(`DELETE FROM gifts WHERE id = ? AND visibility = 'group'`)
      .bind(giftId)
      .run();

    return result.meta.changes > 0;
  }

  async function deleteVisibleGift(requesterUserId: number, giftId: number): Promise<boolean> {
    assertSafeInteger(requesterUserId, 'requesterUserId');
    assertSafeInteger(giftId, 'giftId');

    const result = await db
      .prepare(`DELETE FROM gifts WHERE id = ? AND ${VISIBLE_TO_REQUESTER_SQL}`)
      .bind(giftId, requesterUserId)
      .run();

    return result.meta.changes > 0;
  }

  async function attachMedia(
    giftId: number,
    media: ReadonlyArray<NewGiftMediaInput>,
  ): Promise<GiftMediaRow[]> {
    assertSafeInteger(giftId, 'giftId');

    const existing = await db
      .prepare(`SELECT id FROM gifts WHERE id = ? AND visibility = 'group'`)
      .bind(giftId)
      .first<{ id: number }>();

    if (existing === null) {
      throw new Error(`Cannot attach media: group gift ${giftId} not found`);
    }

    return attachMediaInternal(giftId, media);
  }

  async function attachVisibleMedia(
    requesterUserId: number,
    giftId: number,
    media: ReadonlyArray<NewGiftMediaInput>,
  ): Promise<GiftMediaRow[]> {
    assertSafeInteger(requesterUserId, 'requesterUserId');
    assertSafeInteger(giftId, 'giftId');

    const existing = await db
      .prepare(`SELECT id FROM gifts WHERE id = ? AND ${VISIBLE_TO_REQUESTER_SQL}`)
      .bind(giftId, requesterUserId)
      .first<{ id: number }>();

    if (existing === null) {
      throw new Error(`Cannot attach media: visible gift ${giftId} not found`);
    }

    return attachMediaInternal(giftId, media);
  }

  async function deleteVisibleMedia(
    requesterUserId: number,
    giftId: number,
    mediaIds: ReadonlyArray<number>,
  ): Promise<number> {
    assertSafeInteger(requesterUserId, 'requesterUserId');
    assertSafeInteger(giftId, 'giftId');
    if (mediaIds.length === 0) {
      return 0;
    }
    for (const id of mediaIds) {
      assertSafeInteger(id, 'mediaId');
    }

    const placeholders = mediaIds.map(() => '?').join(', ');
    const result = await db
      .prepare(
        `DELETE FROM gift_media
         WHERE gift_id = ?
           AND id IN (${placeholders})
           AND EXISTS (
             SELECT 1 FROM gifts
             WHERE id = gift_media.gift_id
               AND ${VISIBLE_TO_REQUESTER_SQL}
           )`,
      )
      .bind(giftId, ...mediaIds, requesterUserId)
      .run();

    return result.meta.changes;
  }

  async function getMediaById(mediaId: number): Promise<GiftMediaRow | null> {
    assertSafeInteger(mediaId, 'mediaId');

    return db
      .prepare(
        `SELECT gm.id, gm.gift_id, gm.file_id, gm.file_unique_id, gm.media_type, gm.position
         FROM gift_media gm
         INNER JOIN gifts g ON g.id = gm.gift_id
         WHERE gm.id = ? AND g.visibility IN ('group', 'secret')`,
      )
      .bind(mediaId)
      .first<GiftMediaRow>();
  }

  async function findGiftIdByMessage(chatId: number, messageId: number): Promise<number | null> {
    assertSafeInteger(chatId, 'chatId');
    assertSafeInteger(messageId, 'messageId');

    const row = await db
      .prepare(
        `SELECT gm.gift_id
         FROM gift_messages gm
         INNER JOIN gifts g ON g.id = gm.gift_id
         WHERE gm.chat_id = ? AND gm.message_id = ? AND g.visibility = 'group'`,
      )
      .bind(chatId, messageId)
      .first<{ gift_id: number }>();

    return row === null ? null : row.gift_id;
  }

  async function findBotCardMessage(
    giftId: number,
    chatId: number,
  ): Promise<GiftMessageRow | null> {
    assertSafeInteger(giftId, 'giftId');
    assertSafeInteger(chatId, 'chatId');

    return db
      .prepare(
        `SELECT gm.chat_id, gm.message_id, gm.gift_id, gm.role, gm.created_at
         FROM gift_messages gm
         INNER JOIN gifts g ON g.id = gm.gift_id
         WHERE gm.gift_id = ?
           AND gm.chat_id = ?
           AND gm.role = 'bot_card'
           AND g.visibility = 'group'
         ORDER BY gm.created_at DESC, gm.message_id DESC
         LIMIT 1`,
      )
      .bind(giftId, chatId)
      .first<GiftMessageRow>();
  }

  return {
    createGroupGift,
    createSecretGift,
    getGroupGiftById,
    getVisibleGiftById,
    listGroupGifts,
    listVisibleGifts,
    updateGroupGift,
    updateVisibleGift,
    deleteGroupGift,
    deleteVisibleGift,
    attachMedia,
    attachVisibleMedia,
    deleteVisibleMedia,
    getMediaById,
    recordGiftMessage,
    findGiftIdByMessage,
    findBotCardMessage,
  };
}
