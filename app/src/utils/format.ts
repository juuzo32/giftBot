import type { BudgetFilter, GiftItem, Priority, SortMode, UserInfo } from '../types.ts';

export interface PriorityMeta {
  priority: Priority;
  emoji: string;
  shortLabel: string;
  fullLabel: string;
}

const PRIORITY_META: Readonly<Record<Priority, PriorityMeta>> = {
  1: { priority: 1, emoji: '🔥', shortLabel: 'P1', fullLabel: 'P1 · Must-Have' },
  2: { priority: 2, emoji: '⭐', shortLabel: 'P2', fullLabel: 'P2 · High' },
  3: { priority: 3, emoji: '💡', shortLabel: 'P3', fullLabel: 'P3 · Medium' },
  4: { priority: 4, emoji: '🧊', shortLabel: 'P4', fullLabel: 'P4 · Someday' },
};

export function getPriorityMeta(priority: Priority): PriorityMeta {
  return PRIORITY_META[priority];
}

export function formatPrice(
  priceMinor: number | null,
  currency: string | null,
  fallbackCurrency = 'MDL',
): string {
  if (priceMinor === null) {
    return 'No price';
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
): string {
  if (gift.owner_type === 'shared') {
    return '💑 Shared';
  }
  if (gift.owner_user_id === currentUserId) {
    const me = users.find((u) => u.user_id === currentUserId);
    const custom = partnerLabels[String(currentUserId)];
    if (custom && custom.trim().length > 0) {
      return `👤 ${custom.trim()}`;
    }
    return me ? `👤 ${me.display_name}` : '👤 Mine';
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
    return `👤 Partner`;
  }
  return '👤 Personal';
}

export function formatUrlHost(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return rawUrl;
  }
}

export const BUDGET_OPTIONS: ReadonlyArray<{ value: BudgetFilter; label: string }> = [
  { value: 'all', label: 'Any price' },
  { value: 'under_500', label: '< 500' },
  { value: '500_1500', label: '500–1 500' },
  { value: '1500_3000', label: '1 500–3 000' },
  { value: 'over_3000', label: '3 000+' },
  { value: 'none', label: 'No price' },
];

export const SORT_OPTIONS: ReadonlyArray<{ value: SortMode; label: string }> = [
  { value: 'priority', label: 'Priority' },
  { value: 'price_asc', label: 'Price ↑' },
  { value: 'price_desc', label: 'Price ↓' },
  { value: 'newest', label: 'Newest' },
];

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
