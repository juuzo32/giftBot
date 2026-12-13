import { InlineKeyboard } from 'grammy';
import type {
  DmGiftView,
  GiftRow,
  GiftWithMedia,
  ListFilterState,
  ListOwnerFilter,
  ListSortMode,
  PaginatedResult,
  Priority,
  ShopFilterState,
  ShopOwnerFilter,
  UserRow,
} from '../types.ts';

const ISO_CURRENCY_RE = /^[A-Z]{3}$/;
const URL_CANDIDATE_RE = /\bhttps?:\/\/[^\s<>]+/i;
const ENGLISH_NUMBER_RE = /^\d+(?:[ ,]\d{3})*(?:\.\d{1,2})?$/;
const EUROPEAN_NUMBER_RE = /^\d+(?:[ .]\d{3})*,\d{1,2}$/;

const SYMBOL_CURRENCY_MAP: Readonly<Record<string, string>> = {
  $: 'USD',
  '€': 'EUR',
  '£': 'GBP',
};

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'gbraid',
  'wbraid',
  'msclkid',
  'yclid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'si',
  'mkt_tok',
  'oly_anon_id',
  'oly_enc_id',
  '_hsenc',
  '_hsmi',
  'vero_id',
]);

const SORT_TO_CODE: Readonly<Record<ListSortMode, string>> = {
  priority: 'p',
  newest: 'n',
  price_asc: 'pa',
  price_desc: 'pd',
};

const CODE_TO_SORT: Readonly<Record<string, ListSortMode>> = {
  p: 'priority',
  n: 'newest',
  pa: 'price_asc',
  pd: 'price_desc',
};

const SORT_CYCLE_ORDER: readonly ListSortMode[] = [
  'priority',
  'newest',
  'price_asc',
  'price_desc',
];

const SORT_LABELS: Readonly<Record<ListSortMode, string>> = {
  priority: 'Priority',
  newest: 'Newest',
  price_asc: 'Price ↑',
  price_desc: 'Price ↓',
};

const SHOP_OWNER_TO_CODE: Readonly<Record<ShopOwnerFilter, string>> = {
  all: 'a',
  partner: 'p',
  shared: 's',
};

const CODE_TO_SHOP_OWNER: Readonly<Record<string, ShopOwnerFilter>> = {
  a: 'all',
  p: 'partner',
  s: 'shared',
};

const MAX_CALLBACK_BYTES = 64;
const MAX_MAJOR_PRICE = 1_000_000_000;

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function formatPriority(priority: Priority): string {
  switch (priority) {
    case 1:
      return '🔥 P1';
    case 2:
      return '⭐ P2';
    case 3:
      return '💡 P3';
    case 4:
      return '🧊 P4';
  }
}

export function formatPrice(
  priceMinor: number | null,
  currency: string | null,
  fallbackCurrency = 'MDL',
): string {
  if (priceMinor === null) {
    return 'No price';
  }
  const cur = (currency ?? fallbackCurrency).trim().toUpperCase();
  const amount =
    priceMinor % 100 === 0
      ? String(priceMinor / 100)
      : (priceMinor / 100).toFixed(2);
  return `${amount} ${cur}`;
}

function resolveCurrencyToken(token: string, defaultCurrency: string): string | null {
  const trimmed = token.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const symbolMatch = SYMBOL_CURRENCY_MAP[trimmed];
  if (symbolMatch !== undefined) {
    return symbolMatch;
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'lei' || lower === 'leu') {
    return defaultCurrency.toUpperCase() === 'RON' ? 'RON' : 'MDL';
  }
  const upper = trimmed.toUpperCase();
  if (ISO_CURRENCY_RE.test(upper)) {
    return upper;
  }
  return null;
}

function parseMajorNumber(rawNumber: string): number | null {
  const trimmed = rawNumber.trim();
  if (trimmed.length === 0) {
    return null;
  }
  let normalized: string;
  if (ENGLISH_NUMBER_RE.test(trimmed)) {
    normalized = trimmed.replace(/[ ,]/g, '');
  } else if (EUROPEAN_NUMBER_RE.test(trimmed)) {
    normalized = trimmed.replace(/[ .]/g, '').replace(',', '.');
  } else {
    return null;
  }

  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0 || value > MAX_MAJOR_PRICE) {
    return null;
  }
  return value;
}

export function parsePriceInput(
  raw: string,
  defaultCurrency: string,
): { priceMinor: number; currency: string } | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const normalizedDefault = defaultCurrency.trim().toUpperCase();
  if (!ISO_CURRENCY_RE.test(normalizedDefault)) {
    return null;
  }

  // Match optional leading currency (symbol or 3-letter ISO), number body, optional trailing currency
  const match =
    /^(?:([$€£]|[A-Za-z]{3})\s*)?(\d[\d .,]*(?:\d)?)(?:\s*([$€£]|[A-Za-z]{3}))?$/.exec(
      trimmed,
    );
  if (match === null) {
    return null;
  }

  const prefixCurRaw = match[1];
  const numberRaw = match[2];
  const suffixCurRaw = match[3];

  if (prefixCurRaw !== undefined && suffixCurRaw !== undefined) {
    return null;
  }

  const majorValue = parseMajorNumber(numberRaw);
  if (majorValue === null) {
    return null;
  }

  let currency = normalizedDefault;
  const curToken = prefixCurRaw ?? suffixCurRaw;
  if (curToken !== undefined) {
    const resolved = resolveCurrencyToken(curToken, normalizedDefault);
    if (resolved === null) {
      return null;
    }
    currency = resolved;
  }

  const priceMinor = Math.round(majorValue * 100);
  if (!Number.isSafeInteger(priceMinor) || priceMinor < 0) {
    return null;
  }

  return { priceMinor, currency };
}

function stripTrailingUrlPunctuation(raw: string): string {
  let result = raw.trim();
  const simpleTrailing = /[.,;:!?"'<>]$/;
  const pairs: ReadonlyArray<readonly [string, string]> = [
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
  ];

  let changed = true;
  while (changed && result.length > 0) {
    changed = false;
    if (simpleTrailing.test(result)) {
      result = result.slice(0, -1);
      changed = true;
      continue;
    }
    const lastChar = result[result.length - 1];
    for (const [open, close] of pairs) {
      if (lastChar === close) {
        const openCount = result.split(open).length - 1;
        const closeCount = result.split(close).length - 1;
        if (closeCount > openCount) {
          result = result.slice(0, -1);
          changed = true;
        }
        break;
      }
    }
  }

  return result;
}

function parseHttpUrl(candidate: string): URL | null {
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname || !parsed.hostname.includes('.')) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function extractFirstUrl(text: string): string | null {
  const match = URL_CANDIDATE_RE.exec(text);
  if (match === null) {
    return null;
  }
  const cleaned = stripTrailingUrlPunctuation(match[0]);
  const parsed = parseHttpUrl(cleaned);
  return parsed !== null ? cleaned : null;
}

export function normalizeUrl(rawUrl: string): string | null {
  const cleaned = stripTrailingUrlPunctuation(rawUrl);
  const parsed = parseHttpUrl(cleaned);
  if (parsed === null) {
    return null;
  }

  parsed.hostname = parsed.hostname.toLowerCase();

  // Remove tracking parameters
  const keysToDelete: string[] = [];
  for (const key of parsed.searchParams.keys()) {
    const lower = key.toLowerCase();
    if (lower.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lower)) {
      keysToDelete.push(key);
    }
  }
  for (const key of keysToDelete) {
    parsed.searchParams.delete(key);
  }
  parsed.searchParams.sort();

  if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  }

  if (parsed.hash === '#') {
    parsed.hash = '';
  }

  return parsed.toString();
}

export function formatOwnerLabel(
  gift: Pick<GiftRow, 'owner_type' | 'owner_user_id'>,
  users: ReadonlyArray<UserRow>,
): string {
  if (gift.owner_type === 'shared') {
    return '💑 Shared';
  }
  if (gift.owner_user_id !== null) {
    const owner = users.find((u) => u.user_id === gift.owner_user_id);
    if (owner !== undefined) {
      return `👤 ${owner.display_name}`;
    }
    return `👤 User ${gift.owner_user_id}`;
  }
  return '👤 Personal';
}

function formatDisplayUrl(rawUrl: string): string {
  const parsed = parseHttpUrl(rawUrl);
  if (parsed === null) {
    return rawUrl;
  }
  const host = parsed.hostname.replace(/^www\./, '');
  const path = parsed.pathname === '/' ? '' : parsed.pathname;
  const compact = `${host}${path}`;
  return compact.length > 48 ? `${compact.slice(0, 47)}…` : compact;
}

function truncateLabel(text: string, maxLen: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

function buildBaseGiftCardLines(
  gift: GiftWithMedia,
  users: ReadonlyArray<UserRow>,
  defaultCurrency: string,
): string[] {
  const lines: string[] = [];
  const statusSuffix = gift.status === 'gifted' ? '  <i>(Gifted)</i>' : '';
  lines.push(`🎁 <b>${escapeHtml(gift.title)}</b>${statusSuffix}`);
  lines.push(
    `${formatPriority(gift.priority)} · ${escapeHtml(formatOwnerLabel(gift, users))} · 💰 ${escapeHtml(formatPrice(gift.price_minor, gift.currency, defaultCurrency))}`,
  );

  if (gift.notes !== null && gift.notes.trim().length > 0) {
    lines.push(`📝 ${escapeHtml(gift.notes.trim())}`);
  }

  if (gift.url !== null && gift.url.trim().length > 0) {
    const parsed = parseHttpUrl(gift.url);
    if (parsed !== null) {
      lines.push(
        `🔗 <a href="${escapeHtml(parsed.toString())}">${escapeHtml(formatDisplayUrl(parsed.toString()))}</a>`,
      );
    } else {
      lines.push(`🔗 ${escapeHtml(gift.url)}`);
    }
  }

  if (gift.media.length > 0) {
    const noun = gift.media.length === 1 ? 'attachment' : 'attachments';
    lines.push(`📎 ${gift.media.length} ${noun}`);
  }

  return lines;
}

/**
 * Group-safe gift detail card. NEVER reads or outputs claim data.
 */
export function formatGiftCardHtml(
  gift: GiftWithMedia,
  users: ReadonlyArray<UserRow>,
  defaultCurrency: string,
): string {
  const lines = buildBaseGiftCardLines(gift, users, defaultCurrency);
  lines.push(`<i>#${gift.id}</i>`);
  return lines.join('\n');
}

/**
 * Private DM-only gift detail card with secret claim status and buyer note.
 */
export function formatDmGiftCardHtml(
  gift: DmGiftView,
  users: ReadonlyArray<UserRow>,
  requesterId: number,
  defaultCurrency: string,
): string {
  const lines = buildBaseGiftCardLines(gift, users, defaultCurrency);
  lines.push('');

  if (gift.owner_type === 'shared') {
    lines.push('💑 Shared gift — claim status is visible to both partners in DM');
  }

  if (gift.status === 'gifted') {
    lines.push('🎁 <b>Status:</b> Marked as given');
  } else if (gift.claim === null) {
    lines.push('🔓 <b>Status:</b> Unclaimed');
  } else if (gift.claim.claimed_by_user_id === requesterId) {
    const label =
      gift.claim.state === 'purchased' ? '🛍️ Purchased by you' : '👀 Claimed by you';
    lines.push(`<b>Status:</b> ${label}`);
    if (gift.claim.secret_note !== null && gift.claim.secret_note.trim().length > 0) {
      lines.push(`🤫 <b>Secret note:</b> ${escapeHtml(gift.claim.secret_note.trim())}`);
    }
  } else {
    const claimer = users.find((u) => u.user_id === gift.claim?.claimed_by_user_id);
    const claimerName = claimer !== undefined ? claimer.display_name : 'Partner';
    const verb = gift.claim.state === 'purchased' ? '🛍️ Purchased' : '👀 Claimed';
    lines.push(`<b>Status:</b> ${verb} by ${escapeHtml(claimerName)}`);
  }

  lines.push(`<i>#${gift.id}</i>`);
  return lines.join('\n');
}

export function buildQuickSaveKeyboard(
  gift: GiftRow,
  _botUsername: string,
): InlineKeyboard {
  const kb = new InlineKeyboard();
  const priorities: readonly Priority[] = [1, 2, 3, 4];
  for (const p of priorities) {
    const label = gift.priority === p ? `✓ ${formatPriority(p)}` : formatPriority(p);
    kb.text(label, `c:p:${gift.id}:${p}`);
  }
  kb.row()
    .text(gift.owner_type === 'user' ? '✓ 👤 Mine' : '👤 Mine', `c:o:${gift.id}:u`)
    .text(gift.owner_type === 'shared' ? '✓ 💑 Shared' : '💑 Shared', `c:o:${gift.id}:s`)
    .text('✏️ Price/Note', `g:e:${gift.id}`)
    .row()
    .text('✅ Done', `c:ok:${gift.id}`)
    .text('🗑️ Undo', `c:u:${gift.id}`);
  return kb;
}

export function buildGroupDetailKeyboard(
  gift: GiftRow,
  botUsername: string,
  editing = false,
): InlineKeyboard {
  const kb = new InlineKeyboard()
    .text('🔥 Priority', `g:pm:${gift.id}`)
    .text('✏️ Edit', `g:e:${gift.id}`)
    .text('🗑️ Delete', `g:del:${gift.id}`)
    .row()
    .url('🔒 Claim in DM', `https://t.me/${botUsername}?start=item_${gift.id}`);

  if (editing) {
    kb.row().text('✖️ Cancel Edit', `g:ec:${gift.id}`);
  } else {
    kb.text('✖️ Close', 'ui:close');
  }
  return kb;
}

export function buildDmDetailKeyboard(
  gift: DmGiftView,
  requesterId: number,
  editing = false,
): InlineKeyboard {
  const kb = new InlineKeyboard();
  const claim = gift.claim;
  const isActive = gift.status === 'active';
  const claimedByMe = claim !== null && claim.claimed_by_user_id === requesterId;

  if (isActive) {
    if (claim === null) {
      kb.text('👀 Claim', `s:c:${gift.id}`)
        .text('🛍️ Mark Purchased', `s:p:${gift.id}`)
        .row();
    } else if (claimedByMe) {
      if (claim.state === 'claimed') {
        kb.text('🛍️ Mark Purchased', `s:p:${gift.id}`)
          .text('🎁 Mark Given', `s:g:${gift.id}`)
          .row()
          .text('📝 Secret Note', `s:n:${gift.id}`)
          .text('↩️ Release', `s:r:${gift.id}`)
          .row();
      } else {
        kb.text('🎁 Mark Given', `s:g:${gift.id}`)
          .text('📝 Secret Note', `s:n:${gift.id}`)
          .row()
          .text('↩️ Release', `s:r:${gift.id}`)
          .row();
      }
    }
  }

  if (editing) {
    kb.text('✖️ Cancel Edit', `s:ec:${gift.id}`).row();
  }

  kb.text(
    '◀️ Back to Shop',
    encodeShopCallback({ owner: 'all', priority: null, sort: 'priority', page: 1 }),
  );
  return kb;
}

function assertCallbackBytes(encoded: string): string {
  const byteLength = new TextEncoder().encode(encoded).byteLength;
  if (byteLength > MAX_CALLBACK_BYTES) {
    throw new Error(
      `Callback payload exceeded ${MAX_CALLBACK_BYTES} bytes (${byteLength}): ${encoded}`,
    );
  }
  return encoded;
}

export function encodeListCallback(filter: ListFilterState): string {
  const ownerCode =
    filter.owner === 'all'
      ? 'a'
      : filter.owner === 'shared'
        ? 's'
        : String(Math.trunc(filter.owner));
  const sortCode = SORT_TO_CODE[filter.sort];
  const prioCode = filter.priority === null ? '0' : String(filter.priority);
  const page = Math.max(1, Math.trunc(filter.page));
  return assertCallbackBytes(`l:o=${ownerCode}:s=${sortCode}:p=${prioCode}:pg=${page}`);
}

export function decodeListCallback(data: string): ListFilterState | null {
  const match = /^l:o=([as]|\d+):s=(p|n|pa|pd):p=([0-4]):pg=(\d+)$/.exec(data);
  if (match === null) {
    return null;
  }

  const ownerRaw = match[1];
  let owner: ListOwnerFilter;
  if (ownerRaw === 'a') {
    owner = 'all';
  } else if (ownerRaw === 's') {
    owner = 'shared';
  } else {
    const parsedId = Number(ownerRaw);
    if (!Number.isSafeInteger(parsedId) || parsedId <= 0) {
      return null;
    }
    owner = parsedId;
  }

  const sort = CODE_TO_SORT[match[2]];
  if (sort === undefined) {
    return null;
  }

  const prioNum = Number(match[3]);
  const priority: Priority | null =
    prioNum === 0 ? null : (prioNum as Priority);

  const page = Number(match[4]);
  if (!Number.isSafeInteger(page) || page <= 0) {
    return null;
  }

  return { owner, priority, sort, page };
}

export function encodeShopCallback(filter: ShopFilterState): string {
  const ownerCode = SHOP_OWNER_TO_CODE[filter.owner];
  const sortCode = SORT_TO_CODE[filter.sort];
  const prioCode = filter.priority === null ? '0' : String(filter.priority);
  const page = Math.max(1, Math.trunc(filter.page));
  return assertCallbackBytes(
    `s:l:o=${ownerCode}:s=${sortCode}:p=${prioCode}:pg=${page}`,
  );
}

export function decodeShopCallback(data: string): ShopFilterState | null {
  const match = /^s:l:o=([aps]):s=(p|n|pa|pd):p=([0-4]):pg=(\d+)$/.exec(data);
  if (match === null) {
    return null;
  }

  const owner = CODE_TO_SHOP_OWNER[match[1]];
  const sort = CODE_TO_SORT[match[2]];
  if (owner === undefined || sort === undefined) {
    return null;
  }

  const prioNum = Number(match[3]);
  const priority: Priority | null =
    prioNum === 0 ? null : (prioNum as Priority);

  const page = Number(match[4]);
  if (!Number.isSafeInteger(page) || page <= 0) {
    return null;
  }

  return { owner, priority, sort, page };
}

function nextSortMode(current: ListSortMode): ListSortMode {
  const idx = SORT_CYCLE_ORDER.indexOf(current);
  return SORT_CYCLE_ORDER[(idx + 1) % SORT_CYCLE_ORDER.length];
}

function formatListOwnerFilterLabel(
  owner: ListOwnerFilter,
  users: ReadonlyArray<UserRow>,
): string {
  if (owner === 'all') {
    return 'All';
  }
  if (owner === 'shared') {
    return 'Shared';
  }
  const user = users.find((u) => u.user_id === owner);
  return user !== undefined ? user.display_name : `User ${owner}`;
}

export function buildGroupListMessage(
  result: PaginatedResult<GiftWithMedia>,
  filter: ListFilterState,
  users: ReadonlyArray<UserRow>,
  botUsername: string,
  defaultCurrency: string,
): { text: string; reply_markup: InlineKeyboard } {
  const ownerLabel = formatListOwnerFilterLabel(filter.owner, users);
  const prioLabel = filter.priority === null ? 'All P' : formatPriority(filter.priority);
  const totalPages = Math.max(1, result.totalPages);

  const lines: string[] = [
    `🎁 <b>Gift List</b> · ${escapeHtml(ownerLabel)} · ${escapeHtml(prioLabel)}`,
    `<i>Page ${result.page}/${totalPages} (${result.total} active) · Sort: ${SORT_LABELS[filter.sort]}</i>`,
    '',
  ];

  if (result.items.length === 0) {
    lines.push('No gifts match this filter yet.');
    lines.push('Use /add or share a link or photo to add one.');
  } else {
    result.items.forEach((gift, index) => {
      const num = index + 1;
      lines.push(
        `<b>${num}.</b> ${formatPriority(gift.priority)} <b>${escapeHtml(gift.title)}</b>`,
      );
      lines.push(
        `    ${escapeHtml(formatOwnerLabel(gift, users))} · ${escapeHtml(formatPrice(gift.price_minor, gift.currency, defaultCurrency))}`,
      );
    });
  }

  const kb = new InlineKeyboard();

  // Row 1: Quick-open numbered item buttons
  if (result.items.length > 0) {
    result.items.forEach((gift, index) => {
      kb.text(`${index + 1}`, `g:v:${gift.id}`);
    });
    kb.row();
  }

  // Row 2: Owner filter tabs
  kb.text(
    filter.owner === 'all' ? '✓ All' : 'All',
    encodeListCallback({ ...filter, owner: 'all', page: 1 }),
  );
  for (const user of users.slice(0, 2)) {
    const shortName = truncateLabel(user.display_name, 12);
    const active = filter.owner === user.user_id;
    kb.text(
      active ? `✓ ${shortName}` : shortName,
      encodeListCallback({ ...filter, owner: user.user_id, page: 1 }),
    );
  }
  kb.text(
    filter.owner === 'shared' ? '✓ Shared' : 'Shared',
    encodeListCallback({ ...filter, owner: 'shared', page: 1 }),
  );
  kb.row();

  // Row 3: Priority filter
  kb.text(
    filter.priority === null ? '✓ All' : 'All',
    encodeListCallback({ ...filter, priority: null, page: 1 }),
  );
  const prioButtons: ReadonlyArray<readonly [Priority, string]> = [
    [1, '🔥1'],
    [2, '⭐2'],
    [3, '💡3'],
    [4, '🧊4'],
  ];
  for (const [p, shortLabel] of prioButtons) {
    kb.text(
      filter.priority === p ? `✓${shortLabel}` : shortLabel,
      encodeListCallback({ ...filter, priority: p, page: 1 }),
    );
  }
  kb.row();

  // Row 4: Sort cycle & Pagination
  if (result.page > 1) {
    kb.text('◀️ Prev', encodeListCallback({ ...filter, page: result.page - 1 }));
  }
  kb.text(
    `↕️ ${SORT_LABELS[filter.sort]}`,
    encodeListCallback({ ...filter, sort: nextSortMode(filter.sort), page: 1 }),
  );
  if (result.page < totalPages) {
    kb.text('Next ▶️', encodeListCallback({ ...filter, page: result.page + 1 }));
  }

  // Row 5: Deep link to Secret Shop in DM & Close
  kb.row()
    .url('🔒 Shop in DM', `https://t.me/${botUsername}?start=shop`)
    .text('✖️ Close', 'ui:close');

  return { text: lines.join('\n'), reply_markup: kb };
}

export function buildDmShopMessage(
  result: PaginatedResult<DmGiftView>,
  filter: ShopFilterState,
  users: ReadonlyArray<UserRow>,
  defaultCurrency: string,
): { text: string; reply_markup: InlineKeyboard } {
  const ownerLabel =
    filter.owner === 'all'
      ? 'All'
      : filter.owner === 'partner'
        ? 'Partner'
        : 'Shared';
  const prioLabel = filter.priority === null ? 'All P' : formatPriority(filter.priority);
  const totalPages = Math.max(1, result.totalPages);

  const lines: string[] = [
    `🛍️ <b>Secret Shop</b> · ${ownerLabel} · ${escapeHtml(prioLabel)}`,
    `<i>Page ${result.page}/${totalPages} (${result.total} available) · Sort: ${SORT_LABELS[filter.sort]}</i>`,
    '',
  ];

  if (result.items.length === 0) {
    lines.push('No shoppable gifts match this filter yet.');
  } else {
    result.items.forEach((gift, index) => {
      const num = index + 1;
      const claimBadge =
        gift.claim === null
          ? '🔓'
          : gift.claim.state === 'purchased'
            ? '🛍️'
            : '👀';
      lines.push(
        `<b>${num}.</b> ${claimBadge} ${formatPriority(gift.priority)} <b>${escapeHtml(gift.title)}</b>`,
      );
      lines.push(
        `    ${escapeHtml(formatOwnerLabel(gift, users))} · ${escapeHtml(formatPrice(gift.price_minor, gift.currency, defaultCurrency))}`,
      );
    });
  }

  const kb = new InlineKeyboard();

  // Row 1: Quick-open numbered item buttons
  if (result.items.length > 0) {
    result.items.forEach((gift, index) => {
      kb.text(`${index + 1}`, `s:v:${gift.id}`);
    });
    kb.row();
  }

  // Row 2: Owner filter tabs
  const ownerTabs: ReadonlyArray<readonly [ShopOwnerFilter, string]> = [
    ['all', 'All'],
    ['partner', 'Partner'],
    ['shared', 'Shared'],
  ];
  for (const [ownerVal, label] of ownerTabs) {
    kb.text(
      filter.owner === ownerVal ? `✓ ${label}` : label,
      encodeShopCallback({ ...filter, owner: ownerVal, page: 1 }),
    );
  }
  kb.row();

  // Row 3: Priority filter
  kb.text(
    filter.priority === null ? '✓ All' : 'All',
    encodeShopCallback({ ...filter, priority: null, page: 1 }),
  );
  const prioButtons: ReadonlyArray<readonly [Priority, string]> = [
    [1, '🔥1'],
    [2, '⭐2'],
    [3, '💡3'],
    [4, '🧊4'],
  ];
  for (const [p, shortLabel] of prioButtons) {
    kb.text(
      filter.priority === p ? `✓${shortLabel}` : shortLabel,
      encodeShopCallback({ ...filter, priority: p, page: 1 }),
    );
  }
  kb.row();

  // Row 4: Sort cycle & Pagination
  if (result.page > 1) {
    kb.text('◀️ Prev', encodeShopCallback({ ...filter, page: result.page - 1 }));
  }
  kb.text(
    `↕️ ${SORT_LABELS[filter.sort]}`,
    encodeShopCallback({ ...filter, sort: nextSortMode(filter.sort), page: 1 }),
  );
  if (result.page < totalPages) {
    kb.text('Next ▶️', encodeShopCallback({ ...filter, page: result.page + 1 }));
  }

  return { text: lines.join('\n'), reply_markup: kb };
}
