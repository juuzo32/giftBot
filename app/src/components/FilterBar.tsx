import type {
  BudgetFilter,
  OwnerFilter,
  Priority,
  SortMode,
  UserInfo,
} from '../types.ts';
import {
  BUDGET_OPTIONS,
  getPartnerLabel,
  getPriorityMeta,
  SORT_OPTIONS,
} from '../utils/format.ts';

export interface FilterBarProps {
  owner: OwnerFilter;
  priority: Priority | null;
  budget: BudgetFilter;
  sort: SortMode;
  search: string;
  partner: UserInfo | null;
  partnerLabels: Record<string, string>;
  defaultCurrency: string;
  onOwnerChange: (owner: OwnerFilter) => void;
  onPriorityChange: (priority: Priority | null) => void;
  onBudgetChange: (budget: BudgetFilter) => void;
  onSortChange: (sort: SortMode) => void;
  onSearchChange: (q: string) => void;
}

const PRIORITIES: readonly Priority[] = [1, 2, 3, 4];

export function FilterBar({
  owner,
  priority,
  budget,
  sort,
  search,
  partner,
  partnerLabels,
  defaultCurrency,
  onOwnerChange,
  onPriorityChange,
  onBudgetChange,
  onSortChange,
  onSearchChange,
}: FilterBarProps) {
  const partnerTabLabel = partner
    ? getPartnerLabel(partner, partnerLabels)
    : "Partner's";

  const ownerTabs: ReadonlyArray<{ value: OwnerFilter; label: string }> = [
    { value: 'all', label: 'All' },
    { value: 'mine', label: 'Mine' },
    { value: 'partner', label: partnerTabLabel },
    { value: 'shared', label: '💑 Shared' },
  ];

  const currentSortIndex = SORT_OPTIONS.findIndex((opt) => opt.value === sort);
  const currentSortOption = SORT_OPTIONS[currentSortIndex >= 0 ? currentSortIndex : 0];
  const nextSortOption =
    SORT_OPTIONS[(currentSortIndex + 1) % SORT_OPTIONS.length];

  return (
    <section className="filter-bar" aria-label="Filters and sorting">
      <div className="search-row">
        <label className="visually-hidden" htmlFor="gallery-search">
          Search gifts
        </label>
        <div className="search-input-wrap">
          <span className="search-icon" aria-hidden="true">
            🔍
          </span>
          <input
            id="gallery-search"
            type="search"
            className="search-input"
            placeholder="Search gifts, notes, or links..."
            value={search}
            onInput={(e) => onSearchChange(e.currentTarget.value)}
          />
          {search.length > 0 && (
            <button
              type="button"
              className="search-clear"
              aria-label="Clear search"
              onClick={() => onSearchChange('')}
            >
              ✕
            </button>
          )}
        </div>
        <button
          type="button"
          className="sort-btn"
          title={`Sort: ${currentSortOption.label}`}
          onClick={() => onSortChange(nextSortOption.value)}
        >
          ↕️ {currentSortOption.label}
        </button>
      </div>

      <div className="segmented-tabs" role="tablist" aria-label="Wishlist owner">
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

      <div className="chips-scroll" aria-label="Priority filter">
        <button
          type="button"
          className={`chip${priority === null ? ' is-active' : ''}`}
          aria-pressed={priority === null}
          onClick={() => onPriorityChange(null)}
        >
          All P
        </button>
        {PRIORITIES.map((p) => {
          const meta = getPriorityMeta(p);
          const active = priority === p;
          return (
            <button
              key={p}
              type="button"
              className={`chip${active ? ' is-active' : ''}`}
              aria-pressed={active}
              onClick={() => onPriorityChange(active ? null : p)}
            >
              {meta.emoji} {meta.shortLabel}
            </button>
          );
        })}
      </div>

      <div className="chips-scroll" aria-label="Budget filter">
        {BUDGET_OPTIONS.map((opt) => {
          const active = budget === opt.value;
          const label =
            opt.value !== 'all' && opt.value !== 'none'
              ? `${opt.label} ${defaultCurrency}`
              : opt.label;
          return (
            <button
              key={opt.value}
              type="button"
              className={`chip chip--subtle${active ? ' is-active' : ''}`}
              aria-pressed={active}
              onClick={() => onBudgetChange(active && opt.value !== 'all' ? 'all' : opt.value)}
            >
              {label}
            </button>
          );
        })}
      </div>
    </section>
  );
}
