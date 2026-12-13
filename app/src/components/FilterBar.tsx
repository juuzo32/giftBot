import { t } from '../i18n.ts';
import type {
  AppLanguage,
  OwnerFilter,
  Priority,
  SortMode,
  UserInfo,
} from '../types.ts';
import {
  getPartnerLabel,
  getPriorityMeta,
  getSortOptions,
} from '../utils/format.ts';

export interface FilterBarProps {
  lang: AppLanguage;
  owner: OwnerFilter;
  priority: Priority | null;
  sort: SortMode;
  search: string;
  partner: UserInfo | null;
  partnerLabels: Record<string, string>;
  onOwnerChange: (owner: OwnerFilter) => void;
  onPriorityChange: (priority: Priority | null) => void;
  onSortChange: (sort: SortMode) => void;
  onSearchChange: (q: string) => void;
}

const PRIORITIES: readonly Priority[] = [1, 2, 3, 4];

export function FilterBar({
  lang,
  owner,
  priority,
  sort,
  search,
  partner,
  partnerLabels,
  onOwnerChange,
  onPriorityChange,
  onSortChange,
  onSearchChange,
}: FilterBarProps) {
  const partnerTabLabel = partner
    ? getPartnerLabel(partner, partnerLabels)
    : t(lang, 'common.partnerPossessive');

  const ownerTabs: ReadonlyArray<{ value: OwnerFilter; label: string }> = [
    { value: 'all', label: t(lang, 'filter.ownerAll') },
    { value: 'mine', label: t(lang, 'filter.ownerMine') },
    { value: 'partner', label: partnerTabLabel },
    { value: 'shared', label: `💑 ${t(lang, 'filter.ownerShared')}` },
  ];

  const sortOptions = getSortOptions(lang);
  const currentSortIndex = sortOptions.findIndex((opt) => opt.value === sort);
  const currentSortOption = sortOptions[currentSortIndex >= 0 ? currentSortIndex : 0];
  const nextSortOption =
    sortOptions[(currentSortIndex + 1) % sortOptions.length];

  return (
    <section className="filter-bar" aria-label={t(lang, 'filter.sectionLabel')}>
      <div className="search-row">
        <label className="visually-hidden" htmlFor="gallery-search">
          {t(lang, 'filter.searchLabel')}
        </label>
        <div className="search-input-wrap">
          <span className="search-icon" aria-hidden="true">
            🔍
          </span>
          <input
            id="gallery-search"
            type="search"
            className="search-input"
            placeholder={t(lang, 'filter.searchPlaceholder')}
            value={search}
            onInput={(e) => onSearchChange(e.currentTarget.value)}
          />
          {search.length > 0 && (
            <button
              type="button"
              className="search-clear"
              aria-label={t(lang, 'filter.clearSearch')}
              onClick={() => onSearchChange('')}
            >
              ✕
            </button>
          )}
        </div>
        <button
          type="button"
          className="sort-btn"
          title={t(lang, 'sort.tooltip', { label: currentSortOption.label })}
          onClick={() => onSortChange(nextSortOption.value)}
        >
          ↕️ {currentSortOption.label}
        </button>
      </div>

      <div className="segmented-tabs" role="tablist" aria-label={t(lang, 'filter.ownerListLabel')}>
        {ownerTabs.map((tab) => (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={owner === tab.value}
            className={`segmented-tab${owner === tab.value ? ' is-active' : ''}`}
            onClick={() => onOwnerChange(tab.value)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="chips-scroll" aria-label={t(lang, 'filter.priorityLabel')}>
        <button
          type="button"
          className={`chip${priority === null ? ' is-active' : ''}`}
          aria-pressed={priority === null}
          onClick={() => onPriorityChange(null)}
        >
          {t(lang, 'common.all')}
        </button>
        {PRIORITIES.map((p) => {
          const meta = getPriorityMeta(p, lang);
          const active = priority === p;
          return (
            <button
              key={p}
              type="button"
              className={`chip${active ? ' is-active' : ''}`}
              aria-pressed={active}
              aria-label={meta.label}
              title={meta.label}
              onClick={() => onPriorityChange(active ? null : p)}
            >
              {meta.emoji}
            </button>
          );
        })}
      </div>
    </section>
  );
}
