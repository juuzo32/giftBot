import { t } from '../i18n.ts';
import type { AppLanguage, GiftItem, UserInfo } from '../types.ts';
import {
  formatPrice,
  getPartnerLabel,
  getPriorityMeta,
  resolveOwnerLabel,
} from '../utils/format.ts';

export interface GiftCardProps {
  lang: AppLanguage;
  gift: GiftItem;
  currentUserId: number;
  users: UserInfo[];
  partnerLabels: Record<string, string>;
  defaultCurrency: string;
  onOpen: (gift: GiftItem) => void;
}

export function GiftCard({
  lang,
  gift,
  currentUserId,
  users,
  partnerLabels,
  defaultCurrency,
  onOpen,
}: GiftCardProps) {
  const prio = getPriorityMeta(gift.priority, lang);
  const priceText = formatPrice(gift.price_minor, gift.currency, defaultCurrency, lang);
  const ownerText = resolveOwnerLabel(gift, currentUserId, users, partnerLabels, lang);
  const primaryPhoto = gift.media.find((m) => m.media_type === 'photo') ?? gift.media[0] ?? null;

  const secretPartner =
    gift.owner_user_id !== null
      ? users.find((u) => u.user_id === gift.owner_user_id)
      : users.find((u) => u.user_id !== currentUserId);
  const secretPartnerName = secretPartner
    ? getPartnerLabel(secretPartner, partnerLabels)
    : t(lang, 'common.partner');

  let claimBadge: string | null = null;
  if (gift.canClaim && gift.claim) {
    if (gift.claim.claimed_by_user_id === currentUserId) {
      claimBadge =
        gift.claim.state === 'purchased'
          ? `🛍️ ${t(lang, 'gift.bought')}`
          : `👀 ${t(lang, 'gift.claimed')}`;
    } else {
      claimBadge =
        gift.claim.state === 'purchased'
          ? `🔒 ${t(lang, 'gift.bought')}`
          : `🔒 ${t(lang, 'gift.claimed')}`;
    }
  }

  return (
    <button
      type="button"
      className="gift-card"
      onClick={() => onOpen(gift)}
    >
      <div className="gift-card__media">
        {primaryPhoto !== null && primaryPhoto.media_type === 'photo' ? (
          <img
            src={primaryPhoto.url}
            alt={gift.title}
            loading="lazy"
            className="gift-card__img"
          />
        ) : (
          <div className="gift-card__placeholder" aria-hidden="true">
            <span className="gift-card__placeholder-icon">
              {primaryPhoto !== null ? '📎' : gift.url !== null ? '🔗' : '🎁'}
            </span>
          </div>
        )}
        <span
          className={`pill pill--p${gift.priority} gift-card__prio`}
          aria-label={prio.label}
          title={prio.label}
        >
          {prio.emoji}
        </span>
        {gift.media.length > 1 && (
          <span
            className="gift-card__count"
            aria-label={t(lang, 'gift.photosCount', { count: gift.media.length })}
          >
            📷 {gift.media.length}
          </span>
        )}
        {claimBadge !== null && (
          <span className="gift-card__claim-badge">{claimBadge}</span>
        )}
      </div>
      <div className="gift-card__body">
        <h3 className="gift-card__title">{gift.title}</h3>
        <div className="gift-card__meta">
          <span className="gift-card__price">{priceText}</span>
          <span className="gift-card__owner">{ownerText}</span>
        </div>
        {gift.visibility === 'secret' && (
          <span className="gift-card__secret-badge">
            🤫 {t(lang, 'gift.hiddenFrom', { name: secretPartnerName })}
          </span>
        )}
      </div>
    </button>
  );
}
