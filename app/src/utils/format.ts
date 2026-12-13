import { t } from '../i18n.ts';
import type { AppLanguage, GiftItem, Priority, SortMode, UserInfo } from '../types.ts';

export interface PriorityMeta {
  priority: Priority;
  emoji: string;
  label: string;
}

const PRIORITY_EMOJI: Readonly<Record<Priority, string>> = {
  1: '🔥',
  2: '⭐',
  3: '💡',
  4: '🧊',
};

const PRIORITY_KEY: Readonly<Record<Priority, 'priority.1' | 'priority.2' | 'priority.3' | 'priority.4'>> = {
  1: 'priority.1',
  2: 'priority.2',
  3: 'priority.3',
  4: 'priority.4',
};

export function getPriorityMeta(priority: Priority, lang: AppLanguage = 'en'): PriorityMeta {
  return {
    priority,
    emoji: PRIORITY_EMOJI[priority],
    label: t(lang, PRIORITY_KEY[priority]),
  };
}

export function formatPrice(
  priceMinor: number | null,
  currency: string | null,
  fallbackCurrency = 'MDL',
  lang: AppLanguage = 'en',
): string {
  if (priceMinor === null) {
    return t(lang, 'common.noPrice');
  }
  const code = (currency ?? fallbackCurrency).trim().toUpperCase();
  const major = priceMinor / 100;
  const formatted =
    priceMinor % 100 === 0
      ? major.toLocaleString('en-US', { maximumFractionDigits: 0 }).replaceAll(',', ' ')
      : major.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replaceAll(',', ' ');
  return `${formatted} ${code}`;
}

export function formatMajorInput(priceMinor: number | null): string {
  if (priceMinor === null) {
    return '';
  }
  return priceMinor % 100 === 0
    ? String(priceMinor / 100)
    : (priceMinor / 100).toFixed(2);
}

export function getPartnerLabel(
  user: Pick<UserInfo, 'user_id' | 'display_name'>,
  partnerLabels: Readonly<Record<string, string>>,
): string {
  const custom = partnerLabels[String(user.user_id)];
  if (typeof custom === 'string' && custom.trim().length > 0) {
    return custom.trim();
  }
  return user.display_name;
}

export function resolveOwnerLabel(
  gift: Pick<GiftItem, 'owner_type' | 'owner_user_id'>,
  currentUserId: number,
  users: ReadonlyArray<Pick<UserInfo, 'user_id' | 'display_name'>>,
  partnerLabels: Readonly<Record<string, string>>,
  lang: AppLanguage = 'en',
): string {
  if (gift.owner_type === 'shared') {
    return `💑 ${t(lang, 'owner.shared')}`;
  }
  if (gift.owner_user_id === currentUserId) {
    const me = users.find((u) => u.user_id === currentUserId);
    const custom = partnerLabels[String(currentUserId)];
    if (custom && custom.trim().length > 0) {
      return `👤 ${custom.trim()}`;
    }
    return me ? `👤 ${me.display_name}` : `👤 ${t(lang, 'owner.mine')}`;
  }
  if (gift.owner_user_id !== null) {
    const owner = users.find((u) => u.user_id === gift.owner_user_id);
    if (owner !== undefined) {
      return `👤 ${getPartnerLabel(owner, partnerLabels)}`;
    }
    const custom = partnerLabels[String(gift.owner_user_id)];
    if (custom && custom.trim().length > 0) {
      return `👤 ${custom.trim()}`;
    }
    return `👤 ${t(lang, 'owner.partner')}`;
  }
  return `👤 ${t(lang, 'owner.personal')}`;
}

export function formatUrlHost(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return rawUrl;
  }
}

export function getSortOptions(
  lang: AppLanguage = 'en',
): ReadonlyArray<{ value: SortMode; label: string }> {
  return [
    { value: 'priority', label: t(lang, 'sort.priority') },
    { value: 'price_asc', label: t(lang, 'sort.priceAsc') },
    { value: 'price_desc', label: t(lang, 'sort.priceDesc') },
    { value: 'newest', label: t(lang, 'sort.newest') },
  ];
}

export const SORT_OPTIONS: ReadonlyArray<{ value: SortMode; label: string }> =
  getSortOptions('en');

export function formatCurrencyTotalsMap(totals: Readonly<Record<string, number>>): string {
  const entries = Object.entries(totals).filter(([, minor]) => minor > 0);
  if (entries.length === 0) {
    return '0';
  }
  return entries
    .map(([currency, minor]) => formatPrice(minor, currency, currency))
    .join(' + ');
}

export function computeClaimedTotals(
  items: ReadonlyArray<Pick<GiftItem, 'price_minor' | 'currency' | 'claim'>>,
  defaultCurrency: string,
): {
  plannedByCurrency: Record<string, number>;
  spentByCurrency: Record<string, number>;
  combinedByCurrency: Record<string, number>;
} {
  const plannedByCurrency: Record<string, number> = {};
  const spentByCurrency: Record<string, number> = {};
  const combinedByCurrency: Record<string, number> = {};

  for (const item of items) {
    if (item.price_minor === null || !item.claim) {
      continue;
    }
    const cur = (item.currency ?? defaultCurrency).toUpperCase();
    combinedByCurrency[cur] = (combinedByCurrency[cur] ?? 0) + item.price_minor;
    if (item.claim.state === 'purchased') {
      spentByCurrency[cur] = (spentByCurrency[cur] ?? 0) + item.price_minor;
    } else {
      plannedByCurrency[cur] = (plannedByCurrency[cur] ?? 0) + item.price_minor;
    }
  }

  return { plannedByCurrency, spentByCurrency, combinedByCurrency };
}

function parsePositiveSafeInt(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) {
    return null;
  }
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function parseGiftStartParam(raw: string | null | undefined): number | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed.startsWith('gift_')) {
    return null;
  }
  return parsePositiveSafeInt(trimmed.slice('gift_'.length));
}

export function parseDeepLinkedGiftId(
  search: string,
  startParam?: string | null,
): number | null {
  const fromStartParam = parseGiftStartParam(startParam);
  if (fromStartParam !== null) {
    return fromStartParam;
  }

  const params = new URLSearchParams(search);
  const fromQueryStartParam = parseGiftStartParam(params.get('tgWebAppStartParam'));
  if (fromQueryStartParam !== null) {
    return fromQueryStartParam;
  }

  const giftParam = params.get('gift');
  if (giftParam !== null) {
    return parsePositiveSafeInt(giftParam.trim());
  }

  return null;
}
