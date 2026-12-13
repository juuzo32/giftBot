import type {
  ClaimMutationResult,
  ClaimsRepository,
  ClaimState,
  DmGiftView,
  GiftClaimRow,
  GiftMediaRow,
  GiftRow,
  ListShoppableGiftsQuery,
  ListSortMode,
  PaginatedResult,
} from '../types.ts';

/**
 * SQL NULL-safe partner visibility predicate.
 * Enforces that a requester can NEVER view or mutate claims on their own wishlist,
 * while shared gifts (owner_type = 'shared', owner_user_id IS NULL) remain accessible
 * to both partners without SQL NULL comparison pitfalls.
 */
const PARTNER_VISIBLE_SQL =
  "((g.visibility = 'group' AND (g.owner_type = 'shared' OR g.owner_user_id != ?)) OR (g.visibility = 'secret' AND g.added_by_user_id = ?))";

const DM_GIFT_SELECT_SQL = `
  SELECT
    g.id, g.visibility, g.owner_type, g.owner_user_id, g.added_by_user_id,
    g.title, g.notes, g.priority, g.price_minor, g.currency,
    g.url, g.normalized_url, g.url_meta_status,
    g.source_chat_id, g.source_message_id, g.media_group_id,
    g.status, g.gifted_by_user_id, g.gifted_occasion_tag_id, g.reaction_note,
    g.created_at, g.updated_at, g.gifted_at,
    c.gift_id AS claim_gift_id,
    c.claimed_by_user_id AS claim_claimed_by_user_id,
    c.state AS claim_state,
    c.secret_note AS claim_secret_note,
    c.claimed_at AS claim_claimed_at,
    c.purchased_at AS claim_purchased_at
`;

const MEDIA_COLUMNS = 'id, gift_id, file_id, file_unique_id, media_type, position';

interface JoinedDmGiftRow extends GiftRow {
  claim_gift_id: number | null;
  claim_claimed_by_user_id: number | null;
  claim_state: ClaimState | null;
  claim_secret_note: string | null;
  claim_claimed_at: string | null;
  claim_purchased_at: string | null;
}

function assertSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`${name} must be a safe integer, got: ${String(value)}`);
  }
}

function resolveSortClause(sort: ListSortMode): string {
  switch (sort) {
    case 'priority':
      return 'g.priority ASC, g.created_at DESC, g.id DESC';
    case 'newest':
      return 'g.created_at DESC, g.id DESC';
    case 'price_asc':
      return 'g.price_minor IS NULL ASC, g.price_minor ASC, g.priority ASC, g.id DESC';
    case 'price_desc':
      return 'g.price_minor IS NULL ASC, g.price_minor DESC, g.priority ASC, g.id DESC';
    default: {
      const exhaustive: never = sort;
      throw new Error(`Unsupported sort mode: ${String(exhaustive)}`);
    }
  }
}

function toDmGiftView(
  row: JoinedDmGiftRow,
  media: GiftMediaRow[],
  requesterUserId: number,
): DmGiftView {
  let claim: GiftClaimRow | null = null;
  if (row.claim_gift_id !== null) {
    if (
      row.claim_claimed_by_user_id === null ||
      row.claim_state === null ||
      row.claim_claimed_at === null
    ) {
      throw new Error(`Corrupted gift_claims join row for gift_id=${row.id}`);
    }
    claim = {
      gift_id: row.claim_gift_id,
      claimed_by_user_id: row.claim_claimed_by_user_id,
      state: row.claim_state,
      // Defense-in-depth: never expose another partner's private buyer note.
      secret_note:
        row.claim_claimed_by_user_id === requesterUserId ? row.claim_secret_note : null,
      claimed_at: row.claim_claimed_at,
      purchased_at: row.claim_purchased_at,
    };
  }

  return {
    id: row.id,
    visibility: row.visibility,
    owner_type: row.owner_type,
    owner_user_id: row.owner_user_id,
    added_by_user_id: row.added_by_user_id,
    title: row.title,
    notes: row.notes,
    priority: row.priority,
    price_minor: row.price_minor,
    currency: row.currency,
    url: row.url,
    normalized_url: row.normalized_url,
    url_meta_status: row.url_meta_status,
    source_chat_id: row.source_chat_id,
    source_message_id: row.source_message_id,
    media_group_id: row.media_group_id,
    status: row.status,
    gifted_by_user_id: row.gifted_by_user_id,
    gifted_occasion_tag_id: row.gifted_occasion_tag_id,
    reaction_note: row.reaction_note,
    created_at: row.created_at,
    updated_at: row.updated_at,
    gifted_at: row.gifted_at,
    media,
    claim,
  };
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

async function hydrateDmViews(
  db: D1Database,
  rows: ReadonlyArray<JoinedDmGiftRow>,
  requesterUserId: number,
): Promise<DmGiftView[]> {
  if (rows.length === 0) {
    return [];
  }
  const mediaMap = await fetchMediaMap(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => toDmGiftView(row, mediaMap.get(row.id) ?? [], requesterUserId));
}

export function createClaimsRepository(db: D1Database): ClaimsRepository {
  async function getDmGiftById(
    requesterUserId: number,
    giftId: number,
  ): Promise<DmGiftView | null> {
    assertSafeInteger(requesterUserId, 'requesterUserId');
    assertSafeInteger(giftId, 'giftId');

    const row = await db
      .prepare(
        `${DM_GIFT_SELECT_SQL}
         FROM gifts g
         LEFT JOIN gift_claims c ON c.gift_id = g.id
         WHERE g.id = ? AND ${PARTNER_VISIBLE_SQL}`,
      )
      .bind(giftId, requesterUserId, requesterUserId)
      .first<JoinedDmGiftRow>();

    if (row === null) {
      return null;
    }

    const mediaMap = await fetchMediaMap(db, [giftId]);
    return toDmGiftView(row, mediaMap.get(giftId) ?? [], requesterUserId);
  }

  async function listShoppableGifts(
    requesterUserId: number,
    query?: ListShoppableGiftsQuery,
  ): Promise<PaginatedResult<DmGiftView>> {
    assertSafeInteger(requesterUserId, 'requesterUserId');

    const owner = query?.owner ?? 'all';
    const priority = query?.priority ?? null;
    const sort = query?.sort ?? 'priority';
    const page = Math.max(1, Math.trunc(query?.page ?? 1));
    const pageSize = Math.max(1, Math.trunc(query?.pageSize ?? 5));

    const whereClauses: string[] = ["g.status = 'active'", PARTNER_VISIBLE_SQL];
    const whereParams: unknown[] = [requesterUserId, requesterUserId];

    if (owner === 'partner') {
      whereClauses.push("g.owner_type = 'user' AND g.owner_user_id != ?");
      whereParams.push(requesterUserId);
    } else if (owner === 'shared') {
      whereClauses.push("g.owner_type = 'shared'");
    }

    if (priority !== null) {
      whereClauses.push('g.priority = ?');
      whereParams.push(priority);
    }

    const whereSql = whereClauses.join(' AND ');
    const orderBySql = resolveSortClause(sort);

    const countRow = await db
      .prepare(`SELECT COUNT(*) AS total FROM gifts g WHERE ${whereSql}`)
      .bind(...whereParams)
      .first<{ total: number }>();

    if (countRow === null) {
      throw new Error('Failed to count shoppable gifts');
    }

    const total = Number(countRow.total);
    const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
    const offset = (page - 1) * pageSize;

    const rowsRes = await db
      .prepare(
        `${DM_GIFT_SELECT_SQL}
         FROM gifts g
         LEFT JOIN gift_claims c ON c.gift_id = g.id
         WHERE ${whereSql}
         ORDER BY ${orderBySql}
         LIMIT ? OFFSET ?`,
      )
      .bind(...whereParams, pageSize, offset)
      .all<JoinedDmGiftRow>();

    const items = await hydrateDmViews(db, rowsRes.results, requesterUserId);

    return {
      items,
      total,
      page,
      pageSize,
      totalPages,
    };
  }

  async function listClaimedByUser(requesterUserId: number): Promise<DmGiftView[]> {
    assertSafeInteger(requesterUserId, 'requesterUserId');

    const rowsRes = await db
      .prepare(
        `${DM_GIFT_SELECT_SQL}
         FROM gifts g
         INNER JOIN gift_claims c ON c.gift_id = g.id
         WHERE g.status = 'active'
           AND ${PARTNER_VISIBLE_SQL}
           AND c.claimed_by_user_id = ?
         ORDER BY g.priority ASC, c.claimed_at DESC, g.id DESC`,
      )
      .bind(requesterUserId, requesterUserId, requesterUserId)
      .all<JoinedDmGiftRow>();

    return hydrateDmViews(db, rowsRes.results, requesterUserId);
  }

  async function claimGift(
    requesterUserId: number,
    giftId: number,
  ): Promise<ClaimMutationResult> {
    assertSafeInteger(requesterUserId, 'requesterUserId');
    assertSafeInteger(giftId, 'giftId');

    const existing = await getDmGiftById(requesterUserId, giftId);
    if (existing === null) {
      return { ok: false, reason: 'not_found_or_forbidden' };
    }
    if (existing.status !== 'active') {
      return { ok: false, reason: 'not_active' };
    }
    if (existing.claim !== null) {
      if (existing.claim.claimed_by_user_id !== requesterUserId) {
        return { ok: false, reason: 'already_claimed_by_other' };
      }
      return { ok: true, gift: existing };
    }

    await db
      .prepare(
        `INSERT OR IGNORE INTO gift_claims (gift_id, claimed_by_user_id, state)
         VALUES (?, ?, 'claimed')`,
      )
      .bind(giftId, requesterUserId)
      .run();

    const updated = await getDmGiftById(requesterUserId, giftId);
    if (updated === null) {
      return { ok: false, reason: 'not_found_or_forbidden' };
    }
    if (updated.status !== 'active') {
      return { ok: false, reason: 'not_active' };
    }
    if (updated.claim === null) {
      throw new Error(`Failed to persist claim for gift ${giftId}`);
    }
    if (updated.claim.claimed_by_user_id !== requesterUserId) {
      return { ok: false, reason: 'already_claimed_by_other' };
    }

    return { ok: true, gift: updated };
  }

  async function markPurchased(
    requesterUserId: number,
    giftId: number,
  ): Promise<ClaimMutationResult> {
    assertSafeInteger(requesterUserId, 'requesterUserId');
    assertSafeInteger(giftId, 'giftId');

    const existing = await getDmGiftById(requesterUserId, giftId);
    if (existing === null) {
      return { ok: false, reason: 'not_found_or_forbidden' };
    }
    if (existing.status !== 'active') {
      return { ok: false, reason: 'not_active' };
    }
    if (existing.claim !== null && existing.claim.claimed_by_user_id !== requesterUserId) {
      return { ok: false, reason: 'already_claimed_by_other' };
    }

    if (existing.claim === null) {
      const insertRes = await db
        .prepare(
          `INSERT OR IGNORE INTO gift_claims (gift_id, claimed_by_user_id, state, purchased_at)
           VALUES (?, ?, 'purchased', datetime('now'))`,
        )
        .bind(giftId, requesterUserId)
        .run();

      if (insertRes.meta.changes === 1) {
        const inserted = await getDmGiftById(requesterUserId, giftId);
        if (inserted === null) {
          return { ok: false, reason: 'not_found_or_forbidden' };
        }
        return { ok: true, gift: inserted };
      }
    }

    const updateRes = await db
      .prepare(
        `UPDATE gift_claims
         SET state = 'purchased',
             purchased_at = COALESCE(purchased_at, datetime('now'))
         WHERE gift_id = ?
           AND claimed_by_user_id = ?
           AND EXISTS (
             SELECT 1 FROM gifts g
             WHERE g.id = gift_claims.gift_id
               AND g.status = 'active'
               AND ${PARTNER_VISIBLE_SQL}
           )`,
      )
      .bind(giftId, requesterUserId, requesterUserId, requesterUserId)
      .run();

    const updated = await getDmGiftById(requesterUserId, giftId);
    if (updated === null) {
      return { ok: false, reason: 'not_found_or_forbidden' };
    }
    if (updated.status !== 'active') {
      return { ok: false, reason: 'not_active' };
    }
    if (updated.claim !== null && updated.claim.claimed_by_user_id !== requesterUserId) {
      return { ok: false, reason: 'already_claimed_by_other' };
    }
    if (updateRes.meta.changes === 0 || updated.claim === null) {
      throw new Error(`Failed to mark gift ${giftId} as purchased`);
    }

    return { ok: true, gift: updated };
  }

  async function releaseClaim(requesterUserId: number, giftId: number): Promise<boolean> {
    assertSafeInteger(requesterUserId, 'requesterUserId');
    assertSafeInteger(giftId, 'giftId');

    const result = await db
      .prepare(
        `DELETE FROM gift_claims
         WHERE gift_id = ?
           AND claimed_by_user_id = ?
           AND EXISTS (
             SELECT 1 FROM gifts g
             WHERE g.id = gift_claims.gift_id
               AND ${PARTNER_VISIBLE_SQL}
           )`,
      )
      .bind(giftId, requesterUserId, requesterUserId, requesterUserId)
      .run();

    return result.meta.changes > 0;
  }

  async function setSecretNote(
    requesterUserId: number,
    giftId: number,
    note: string | null,
  ): Promise<GiftClaimRow | null> {
    assertSafeInteger(requesterUserId, 'requesterUserId');
    assertSafeInteger(giftId, 'giftId');

    const result = await db
      .prepare(
        `UPDATE gift_claims
         SET secret_note = ?
         WHERE gift_id = ?
           AND claimed_by_user_id = ?
           AND EXISTS (
             SELECT 1 FROM gifts g
             WHERE g.id = gift_claims.gift_id
               AND ${PARTNER_VISIBLE_SQL}
           )`,
      )
      .bind(note, giftId, requesterUserId, requesterUserId, requesterUserId)
      .run();

    if (result.meta.changes === 0) {
      return null;
    }

    const row = await db
      .prepare(
        `SELECT gift_id, claimed_by_user_id, state, secret_note, claimed_at, purchased_at
         FROM gift_claims
         WHERE gift_id = ? AND claimed_by_user_id = ?`,
      )
      .bind(giftId, requesterUserId)
      .first<GiftClaimRow>();

    if (row === null) {
      throw new Error(`Failed to reload gift_claims row after setSecretNote for gift ${giftId}`);
    }

    return row;
  }

  async function markGiven(
    requesterUserId: number,
    giftId: number,
    reactionNote?: string | null,
  ): Promise<DmGiftView | null> {
    assertSafeInteger(requesterUserId, 'requesterUserId');
    assertSafeInteger(giftId, 'giftId');

    // STRICT INVARIANT: reaction_note comes exclusively from the explicit reactionNote
    // parameter and NEVER reads or copies gift_claims.secret_note.
    const explicitReactionNote = reactionNote ?? null;

    const result = await db
      .prepare(
        `UPDATE gifts
         SET status = 'gifted',
             gifted_by_user_id = ?,
             gifted_at = datetime('now'),
             updated_at = datetime('now'),
             reaction_note = ?
         WHERE id = ?
           AND status = 'active'
           AND (
             (visibility = 'group' AND (owner_type = 'shared' OR owner_user_id != ?))
             OR
             (visibility = 'secret' AND added_by_user_id = ?)
           )`,
      )
      .bind(requesterUserId, explicitReactionNote, giftId, requesterUserId, requesterUserId)
      .run();

    if (result.meta.changes === 0) {
      return null;
    }

    const updated = await getDmGiftById(requesterUserId, giftId);
    if (updated === null) {
      throw new Error(`Failed to reload gift ${giftId} after markGiven`);
    }
    return updated;
  }

  return {
    listShoppableGifts,
    getDmGiftById,
    listClaimedByUser,
    claimGift,
    markPurchased,
    releaseClaim,
    setSecretNote,
    markGiven,
  };
}
