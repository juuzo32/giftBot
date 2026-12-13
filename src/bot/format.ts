import type { GiftRow, Priority, UserRow } from '../types.ts';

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
