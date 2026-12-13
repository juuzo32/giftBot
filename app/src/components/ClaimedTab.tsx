import { t } from '../i18n.ts';
import type { AppLanguage, GiftItem, UserInfo } from '../types.ts';
import {
  computeClaimedTotals,
  formatCurrencyTotalsMap,
  formatPrice,
  getPriorityMeta,
  resolveOwnerLabel,
} from '../utils/format.ts';

export interface ClaimedTabProps {
  lang: AppLanguage;
  items: GiftItem[];
  loading: boolean;
  currentUserId: number;
  users: UserInfo[];
  partnerLabels: Record<string, string>;
  defaultCurrency: string;
  onOpenGift: (gift: GiftItem) => void;
}

export function ClaimedTab({
  lang,
  items,
  loading,
  currentUserId,
  users,
  partnerLabels,
  defaultCurrency,
  onOpenGift,
}: ClaimedTabProps) {
  const { combinedByCurrency } = computeClaimedTotals(items, defaultCurrency);

  return (
    <section className="claimed-tab" aria-label={t(lang, 'claimed.sectionLabel')}>
      <div className="summary-card">
        <div className="summary-card__total">
          <span>{t(lang, 'claimed.totalBudget')}</span>
          <strong>{formatCurrencyTotalsMap(combinedByCurrency)}</strong>
        </div>
      </div>

      {loading ? (
        <div className="empty-state">{t(lang, 'claimed.loading')}</div>
      ) : items.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state__icon" aria-hidden="true">
            🛍️
          </div>
          <h3>{t(lang, 'claimed.emptyTitle')}</h3>
          <p>{t(lang, 'claimed.emptyDesc')}</p>
        </div>
      ) : (
        <div className="claimed-list">
          {items.map((gift) => {
            const prio = getPriorityMeta(gift.priority, lang);
            const stateLabel =
              gift.claim?.state === 'purchased'
                ? `🛍️ ${t(lang, 'gift.purchased')}`
                : `👀 ${t(lang, 'gift.claimed')}`;
            const ownerLabel = resolveOwnerLabel(
              gift,
              currentUserId,
              users,
              partnerLabels,
              lang,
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
                    <span aria-label={prio.label} title={prio.label}>
                      {prio.emoji}
                    </span>
                    <span>{ownerLabel}</span>
                    <span>
                      {formatPrice(gift.price_minor, gift.currency, defaultCurrency, lang)}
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
