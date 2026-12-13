import type { GiftItem, UserInfo } from '../types.ts';
import {
  computeClaimedTotals,
  formatCurrencyTotalsMap,
  formatPrice,
  getPriorityMeta,
  resolveOwnerLabel,
} from '../utils/format.ts';

export interface ClaimedTabProps {
  items: GiftItem[];
  loading: boolean;
  currentUserId: number;
  users: UserInfo[];
  partnerLabels: Record<string, string>;
  defaultCurrency: string;
  onOpenGift: (gift: GiftItem) => void;
}

export function ClaimedTab({
  items,
  loading,
  currentUserId,
  users,
  partnerLabels,
  defaultCurrency,
  onOpenGift,
}: ClaimedTabProps) {
  const { plannedByCurrency, spentByCurrency, combinedByCurrency } =
    computeClaimedTotals(items, defaultCurrency);

  const claimedCount = items.filter((i) => i.claim?.state === 'claimed').length;
  const purchasedCount = items.filter((i) => i.claim?.state === 'purchased').length;

  return (
    <section className="claimed-tab" aria-label="My secret shopping tracker">
      <div className="summary-card">
        <div className="summary-card__row">
          <div className="summary-stat">
            <span className="summary-stat__label">👀 Claimed ({claimedCount})</span>
            <strong className="summary-stat__value">
              {formatCurrencyTotalsMap(plannedByCurrency)}
            </strong>
          </div>
          <div className="summary-stat">
            <span className="summary-stat__label">🛍️ Purchased ({purchasedCount})</span>
            <strong className="summary-stat__value">
              {formatCurrencyTotalsMap(spentByCurrency)}
            </strong>
          </div>
        </div>
        <div className="summary-card__total">
          <span>Total budget</span>
          <strong>{formatCurrencyTotalsMap(combinedByCurrency)}</strong>
        </div>
      </div>

      {loading ? (
        <div className="empty-state">Loading your secret shopping list...</div>
      ) : items.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state__icon" aria-hidden="true">
            🛍️
          </div>
          <h3>Nothing claimed yet</h3>
          <p>
            Open any partner or shared gift in the Gallery to claim it or mark it purchased privately.
          </p>
        </div>
      ) : (
        <div className="claimed-list">
          {items.map((gift) => {
            const prio = getPriorityMeta(gift.priority);
            const stateLabel =
              gift.claim?.state === 'purchased' ? '🛍️ Purchased' : '👀 Claimed';
            const ownerLabel = resolveOwnerLabel(
              gift,
              currentUserId,
              users,
              partnerLabels,
            );
            const thumb = gift.media.find((m) => m.media_type === 'photo') ?? null;

            return (
              <button
                key={gift.id}
                type="button"
                className="claimed-row"
                onClick={() => onOpenGift(gift)}
              >
                <div className="claimed-row__thumb">
                  {thumb !== null ? (
                    <img src={thumb.url} alt="" loading="lazy" />
                  ) : (
                    <span aria-hidden="true">🎁</span>
                  )}
                </div>
                <div className="claimed-row__main">
                  <div className="claimed-row__top">
                    <span className="claimed-row__title">{gift.title}</span>
                    <span className="claimed-row__state">{stateLabel}</span>
                  </div>
                  <div className="claimed-row__meta">
                    <span>
                      {prio.emoji} {prio.shortLabel}
                    </span>
                    <span>{ownerLabel}</span>
                    <span>
                      {formatPrice(gift.price_minor, gift.currency, defaultCurrency)}
                    </span>
                  </div>
                  {gift.claim?.secret_note && (
                    <div className="claimed-row__note">
                      📝 {gift.claim.secret_note}
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
