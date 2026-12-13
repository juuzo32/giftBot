import { useEffect, useRef, useState } from 'preact/hooks';
import {
  deleteGift,
  markGiftGiven,
  mutateGiftClaim,
  updateGift,
} from '../api.ts';
import { t } from '../i18n.ts';
import {
  hapticImpact,
  hapticNotification,
  hapticSelection,
  openExternalLink,
} from '../telegram.ts';
import type {
  AppLanguage,
  GiftItem,
  Priority,
  UserInfo,
} from '../types.ts';
import {
  formatMajorInput,
  formatPrice,
  formatUrlHost,
  getPartnerLabel,
  getPriorityMeta,
  resolveOwnerLabel,
} from '../utils/format.ts';
import { attachFormValidation } from '../utils/formValidation.ts';
import { ModalDialog } from './ModalDialog.tsx';
import { PhotoPicker } from './PhotoPicker.tsx';

export interface GiftDetailSheetProps {
  lang: AppLanguage;
  gift: GiftItem | null;
  onClose: () => void;
  currentUserId: number;
  partner: UserInfo | null;
  users: UserInfo[];
  partnerLabels: Record<string, string>;
  defaultCurrency: string;
  onUpdated: (gift: GiftItem) => void;
  onDeleted: (giftId: number) => void;
  onGiven: (giftId: number) => void;
  onToast: (message: string) => void;
}

const CURRENCIES = ['MDL', 'EUR', 'USD', 'RON'] as const;
const PRIORITIES: readonly Priority[] = [1, 2, 3, 4];

function resolveGiftOwnerKey(
  gift: GiftItem,
  currentUserId: number,
): 'mine' | 'partner' | 'shared' {
  if (gift.owner_type === 'shared') return 'shared';
  if (gift.owner_user_id === currentUserId) return 'mine';
  return 'partner';
}

export function GiftDetailSheet({
  lang,
  gift,
  onClose,
  currentUserId,
  partner,
  users,
  partnerLabels,
  defaultCurrency,
  onUpdated,
  onDeleted,
  onGiven,
  onToast,
}: GiftDetailSheetProps) {
  const editFormRef = useRef<HTMLFormElement>(null);
  const [slideIndex, setSlideIndex] = useState(0);
  const [editing, setEditing] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [confirmGivenOpen, setConfirmGivenOpen] = useState(false);
  const [reactionNote, setReactionNote] = useState('');
  const [secretNoteDraft, setSecretNoteDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Edit form fields
  const [editTitle, setEditTitle] = useState('');
  const [editOwner, setEditOwner] = useState<'mine' | 'partner' | 'shared'>('mine');
  const [editPrice, setEditPrice] = useState('');
  const [editCurrency, setEditCurrency] = useState(defaultCurrency);
  const [editUrl, setEditUrl] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [removedMediaIds, setRemovedMediaIds] = useState<number[]>([]);
  const [addedPhotos, setAddedPhotos] = useState<string[]>([]);

  useEffect(() => {
    if (gift === null) {
      return;
    }
    setSlideIndex(0);
    setEditing(false);
    setConfirmDeleteOpen(false);
    setConfirmGivenOpen(false);
    setReactionNote('');
    setSecretNoteDraft(gift.claim?.secret_note ?? '');
    setErrorMsg(null);
    setEditTitle(gift.title);
    setEditOwner(resolveGiftOwnerKey(gift, currentUserId));
    setEditPrice(formatMajorInput(gift.price_minor));
    setEditCurrency(gift.currency ?? defaultCurrency);
    setEditUrl(gift.url ?? '');
    setEditNotes(gift.notes ?? '');
    setRemovedMediaIds([]);
    setAddedPhotos([]);
  }, [gift?.id, gift?.updated_at, gift?.claim?.secret_note, currentUserId, defaultCurrency]);

  useEffect(() => {
    if (!editing || editFormRef.current === null) {
      return;
    }
    return attachFormValidation(editFormRef.current);
  }, [editing]);

  if (gift === null) {
    return null;
  }

  const photos = gift.media.filter((m) => m.media_type === 'photo');
  const clampedSlide = Math.min(slideIndex, Math.max(0, photos.length - 1));
  const ownerLabel = resolveOwnerLabel(gift, currentUserId, users, partnerLabels, lang);
  const partnerName = partner
    ? getPartnerLabel(partner, partnerLabels)
    : t(lang, 'common.partnerNotJoined');
  const secretPartner =
    gift.owner_user_id !== null
      ? users.find((u) => u.user_id === gift.owner_user_id)
      : partner ?? undefined;
  const secretPartnerName = secretPartner
    ? getPartnerLabel(secretPartner, partnerLabels)
    : t(lang, 'common.partner');

  const handlePriorityTap = async (nextPriority: Priority) => {
    if (busy || gift.priority === nextPriority) {
      return;
    }
    hapticSelection();
    setBusy(true);
    setErrorMsg(null);
    try {
      const updated = await updateGift(gift.id, { priority: nextPriority });
      onUpdated(updated);
      const nextMeta = getPriorityMeta(nextPriority, lang);
      onToast(
        t(lang, 'toast.priorityUpdated', {
          emoji: nextMeta.emoji,
          label: nextMeta.label,
        }),
      );
    } catch (err) {
      hapticNotification('error');
      setErrorMsg(err instanceof Error ? err.message : t(lang, 'toast.priorityError'));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async (e: Event) => {
    e.preventDefault();
    const form = editFormRef.current;
    if (form !== null && !form.checkValidity()) {
      const firstInvalid = form.querySelector(':invalid');
      if (firstInvalid instanceof HTMLElement) {
        firstInvalid.focus();
      }
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    try {
      const updated = await updateGift(gift.id, {
        title: editTitle.trim(),
        owner: editOwner,
        price: editPrice.trim().length > 0 ? editPrice.trim() : null,
        currency: editPrice.trim().length > 0 ? editCurrency : null,
        url: editUrl.trim().length > 0 ? editUrl.trim() : null,
        notes: editNotes.trim().length > 0 ? editNotes.trim() : null,
        removeMediaIds: removedMediaIds.length > 0 ? removedMediaIds : undefined,
        addPhotos: addedPhotos.length > 0 ? addedPhotos : undefined,
      });
      hapticNotification('success');
      setEditing(false);
      onUpdated(updated);
      onToast(t(lang, 'toast.giftUpdated'));
    } catch (err) {
      hapticNotification('error');
      setErrorMsg(err instanceof Error ? err.message : t(lang, 'form.saveChangesError'));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await deleteGift(gift.id);
      hapticNotification('success');
      setConfirmDeleteOpen(false);
      onDeleted(gift.id);
      onClose();
      onToast(t(lang, 'toast.giftDeleted'));
    } catch (err) {
      hapticNotification('error');
      setErrorMsg(err instanceof Error ? err.message : t(lang, 'toast.deleteError'));
    } finally {
      setBusy(false);
    }
  };

  const handleClaimAction = async (
    action: 'claim' | 'purchase' | 'release',
  ) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      hapticImpact('medium');
      const updated = await mutateGiftClaim(gift.id, { action });
      hapticNotification('success');
      onUpdated(updated);
      if (action === 'claim') onToast(t(lang, 'toast.giftClaimed'));
      if (action === 'purchase') onToast(t(lang, 'toast.giftPurchased'));
      if (action === 'release') onToast(t(lang, 'toast.claimReleased'));
    } catch (err) {
      hapticNotification('error');
      setErrorMsg(err instanceof Error ? err.message : t(lang, 'toast.claimError'));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSecretNote = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      const updated = await mutateGiftClaim(gift.id, {
        action: 'note',
        secretNote: secretNoteDraft.trim().length > 0 ? secretNoteDraft.trim() : null,
      });
      hapticNotification('success');
      onUpdated(updated);
      onToast(t(lang, 'toast.secretNoteSaved'));
    } catch (err) {
      hapticNotification('error');
      setErrorMsg(err instanceof Error ? err.message : t(lang, 'toast.secretNoteError'));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmGiven = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await markGiftGiven(
        gift.id,
        reactionNote.trim().length > 0 ? reactionNote.trim() : null,
      );
      hapticNotification('success');
      setConfirmGivenOpen(false);
      onGiven(gift.id);
      onClose();
      onToast(t(lang, 'toast.giftGiven'));
    } catch (err) {
      hapticNotification('error');
      setErrorMsg(err instanceof Error ? err.message : t(lang, 'toast.givenError'));
    } finally {
      setBusy(false);
    }
  };

  const claimedByMe =
    gift.claim !== undefined &&
    gift.claim !== null &&
    gift.claim.claimed_by_user_id === currentUserId;
  const claimedByPartner =
    gift.claim !== undefined &&
    gift.claim !== null &&
    gift.claim.claimed_by_user_id !== currentUserId;

  const partnerClaimer = claimedByPartner
    ? users.find((u) => u.user_id === gift.claim?.claimed_by_user_id)
    : undefined;
  const partnerClaimerLabel = partnerClaimer
    ? getPartnerLabel(partnerClaimer, partnerLabels)
    : t(lang, 'common.partner');

  return (
    <>
      <ModalDialog
        open={gift !== null}
        onClose={onClose}
        title={editing ? t(lang, 'form.editGiftTitle') : gift.title}
        lang={lang}
        variant="sheet"
        headerExtra={
          !editing && (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => setEditing(true)}
            >
              ✏️ {t(lang, 'detail.edit')}
            </button>
          )
        }
      >
        {errorMsg !== null && (
          <div className="banner banner--error" role="alert">
            {errorMsg}
          </div>
        )}

        {!editing ? (
          <div className="detail-stack">
            {photos.length > 0 && (
              <div className="carousel" aria-label={t(lang, 'detail.photosLabel')}>
                <div className="carousel__frame">
                  <img
                    src={photos[clampedSlide].url}
                    alt={t(lang, 'detail.photoAlt', {
                      title: gift.title,
                      current: clampedSlide + 1,
                      total: photos.length,
                    })}
                    className="carousel__img"
                  />
                  {photos.length > 1 && (
                    <>
                      <button
                        type="button"
                        className="carousel__nav carousel__nav--prev"
                        aria-label={t(lang, 'detail.prevPhoto')}
                        disabled={clampedSlide === 0}
                        onClick={() => setSlideIndex((i) => Math.max(0, i - 1))}
                      >
                        ‹
                      </button>
                      <button
                        type="button"
                        className="carousel__nav carousel__nav--next"
                        aria-label={t(lang, 'detail.nextPhoto')}
                        disabled={clampedSlide === photos.length - 1}
                        onClick={() =>
                          setSlideIndex((i) => Math.min(photos.length - 1, i + 1))
                        }
                      >
                        ›
                      </button>
                    </>
                  )}
                </div>
                {photos.length > 1 && (
                  <div className="carousel__dots">
                    {photos.map((photo, idx) => (
                      <button
                        key={photo.id}
                        type="button"
                        aria-label={t(lang, 'detail.viewPhoto', { index: idx + 1 })}
                        className={`carousel__dot${idx === clampedSlide ? ' is-active' : ''}`}
                        onClick={() => setSlideIndex(idx)}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="detail-badges">
              <span className="badge">{ownerLabel}</span>
              <span className="badge badge--price">
                💰 {formatPrice(gift.price_minor, gift.currency, defaultCurrency, lang)}
              </span>
              {gift.visibility === 'secret' && (
                <span className="badge badge--secret">
                  🤫 {t(lang, 'gift.hiddenFrom', { name: secretPartnerName })}
                </span>
              )}
              {gift.media.length > 0 && photos.length === 0 && (
                <span className="badge">
                  📎 {t(lang, 'gift.attachmentsCount', { count: gift.media.length })}
                </span>
              )}
            </div>

            {gift.url !== null && (
              <button
                type="button"
                className="link-card"
                onClick={() => openExternalLink(gift.url!)}
              >
                <span>🔗 {formatUrlHost(gift.url)}</span>
                <span className="link-card__cta">{t(lang, 'detail.openLink')}</span>
              </button>
            )}

            {gift.notes !== null && (
              <div className="detail-notes">
                <div className="detail-section-label">{t(lang, 'detail.notes')}</div>
                <p className="detail-notes__text">{gift.notes}</p>
              </div>
            )}

            <div className="detail-section">
              <div className="detail-section-label">{t(lang, 'detail.priority')}</div>
              <div className="priority-grid">
                {PRIORITIES.map((p) => {
                  const meta = getPriorityMeta(p, lang);
                  const active = gift.priority === p;
                  return (
                    <button
                      key={p}
                      type="button"
                      disabled={busy}
                      className={`chip${active ? ' is-active' : ''}`}
                      aria-pressed={active}
                      aria-label={meta.label}
                      title={meta.label}
                      onClick={() => handlePriorityTap(p)}
                    >
                      {meta.emoji}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Server-enforced Secret Shop section */}
            <div className="secret-box">
              {!gift.canClaim ? (
                <>
                  <div className="secret-box__title">🤫 {t(lang, 'detail.yourWishlistTitle')}</div>
                  <p className="secret-box__desc">{t(lang, 'detail.yourWishlistDesc')}</p>
                </>
              ) : (
                <>
                  <div className="secret-box__title">🛍️ {t(lang, 'detail.secretShopTitle')}</div>
                  {gift.owner_type === 'shared' && (
                    <p className="secret-box__notice">
                      💑 {t(lang, 'detail.sharedNotice')}
                    </p>
                  )}

                  {gift.status === 'gifted' ? (
                    <p className="secret-box__desc">🎁 {t(lang, 'detail.markedAsGiven')}</p>
                  ) : gift.claim === null || gift.claim === undefined ? (
                    <div className="secret-actions">
                      <button
                        type="button"
                        disabled={busy}
                        className="btn btn--primary"
                        onClick={() => handleClaimAction('claim')}
                      >
                        👀 {t(lang, 'detail.claim')}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        className="btn btn--secondary"
                        onClick={() => handleClaimAction('purchase')}
                      >
                        🛍️ {t(lang, 'detail.markPurchased')}
                      </button>
                    </div>
                  ) : claimedByMe ? (
                    <div className="secret-claimed-panel">
                      <div className="secret-status-pill">
                        {gift.claim.state === 'purchased'
                          ? `🛍️ ${t(lang, 'detail.purchasedByYou')}`
                          : `👀 ${t(lang, 'detail.claimedByYou')}`}
                      </div>
                      <div className="secret-actions">
                        {gift.claim.state === 'claimed' && (
                          <button
                            type="button"
                            disabled={busy}
                            className="btn btn--primary"
                            onClick={() => handleClaimAction('purchase')}
                          >
                            🛍️ {t(lang, 'detail.markPurchased')}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          className="btn btn--secondary"
                          onClick={() => setConfirmGivenOpen(true)}
                        >
                          🎁 {t(lang, 'detail.markGiven')}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          className="btn btn--ghost"
                          onClick={() => handleClaimAction('release')}
                        >
                          ↩️ {t(lang, 'detail.release')}
                        </button>
                      </div>

                      <form className="secret-note-form" onSubmit={handleSaveSecretNote}>
                        <label htmlFor="secret-note-input">
                          📝 {t(lang, 'detail.secretNoteLabel')}
                        </label>
                        <textarea
                          id="secret-note-input"
                          rows={2}
                          maxLength={1000}
                          placeholder={t(lang, 'detail.secretNotePlaceholder')}
                          value={secretNoteDraft}
                          onInput={(e) => setSecretNoteDraft(e.currentTarget.value)}
                        />
                        <button
                          type="submit"
                          disabled={busy}
                          className="btn btn--secondary btn--sm"
                        >
                          {t(lang, 'detail.saveSecretNote')}
                        </button>
                      </form>
                    </div>
                  ) : (
                    <p className="secret-box__desc">
                      {gift.claim.state === 'purchased'
                        ? `🛍️ ${t(lang, 'detail.purchasedByPartner', { name: partnerClaimerLabel })}`
                        : `👀 ${t(lang, 'detail.claimedByPartner', { name: partnerClaimerLabel })}`}
                    </p>
                  )}
                </>
              )}
            </div>

            <div className="detail-footer">
              <button
                type="button"
                className="btn btn--danger btn--full"
                disabled={busy}
                onClick={() => setConfirmDeleteOpen(true)}
              >
                🗑️ {t(lang, 'detail.deleteGift')}
              </button>
            </div>
          </div>
        ) : (
          <form ref={editFormRef} className="stack-form" onSubmit={handleSaveEdit} noValidate>
            <div className="field">
              <label htmlFor="edit-title">{t(lang, 'form.titleLabel')}</label>
              <span id="edit-title-hint" className="hint">
                {t(lang, 'form.titleHintEdit')}
              </span>
              <input
                id="edit-title"
                type="text"
                required
                maxLength={200}
                aria-describedby="edit-title-hint"
                data-error="edit-title-error"
                value={editTitle}
                onInput={(e) => setEditTitle(e.currentTarget.value)}
              />
              <div id="edit-title-error" className="error-msg">
                <span role="img" aria-label={t(lang, 'common.error')}>
                  ❌
                </span>{' '}
                {t(lang, 'form.titleError')}
              </div>
            </div>

            <div className="field">
              <span className="field__label">{t(lang, 'form.ownerLabel')}</span>
              <div className="segmented-tabs">
                <button
                  type="button"
                  className={`segmented-tab${editOwner === 'mine' ? ' is-active' : ''}`}
                  onClick={() => setEditOwner('mine')}
                >
                  👤 {t(lang, 'owner.mine')}
                </button>
                <button
                  type="button"
                  disabled={partner === null}
                  className={`segmented-tab${editOwner === 'partner' ? ' is-active' : ''}`}
                  onClick={() => setEditOwner('partner')}
                >
                  {partnerName}
                </button>
                <button
                  type="button"
                  className={`segmented-tab${editOwner === 'shared' ? ' is-active' : ''}`}
                  onClick={() => setEditOwner('shared')}
                >
                  💑 {t(lang, 'owner.shared')}
                </button>
              </div>
            </div>

            <div className="field-row">
              <div className="field field--grow">
                <label htmlFor="edit-price">{t(lang, 'form.priceLabel')}</label>
                <span id="edit-price-hint" className="hint">
                  {t(lang, 'form.priceHintEdit')}
                </span>
                <input
                  id="edit-price"
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  aria-describedby="edit-price-hint"
                  data-error="edit-price-error"
                  value={editPrice}
                  onInput={(e) => setEditPrice(e.currentTarget.value)}
                />
                <div id="edit-price-error" className="error-msg">
                  <span role="img" aria-label={t(lang, 'common.error')}>
                    ❌
                  </span>{' '}
                  {t(lang, 'form.priceErrorEdit')}
                </div>
              </div>

              <div className="field field--currency">
                <label htmlFor="edit-currency">{t(lang, 'form.currencyLabel')}</label>
                <span className="hint" aria-hidden="true">
                  ISO
                </span>
                <select
                  id="edit-currency"
                  value={editCurrency}
                  onChange={(e) => setEditCurrency(e.currentTarget.value)}
                >
                  {CURRENCIES.map((cur) => (
                    <option key={cur} value={cur}>
                      {cur}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field">
              <label htmlFor="edit-url">{t(lang, 'form.linkLabel')}</label>
              <span id="edit-url-hint" className="hint">
                {t(lang, 'form.linkHint')}
              </span>
              <input
                id="edit-url"
                type="url"
                aria-describedby="edit-url-hint"
                data-error="edit-url-error"
                value={editUrl}
                onInput={(e) => setEditUrl(e.currentTarget.value)}
              />
              <div id="edit-url-error" className="error-msg">
                <span role="img" aria-label={t(lang, 'common.error')}>
                  ❌
                </span>{' '}
                {t(lang, 'form.linkError')}
              </div>
            </div>

            <div className="field">
              <label htmlFor="edit-notes">{t(lang, 'form.notesLabel')}</label>
              <span id="edit-notes-hint" className="hint">
                {t(lang, 'form.notesHintEdit')}
              </span>
              <textarea
                id="edit-notes"
                rows={3}
                maxLength={2000}
                aria-describedby="edit-notes-hint"
                value={editNotes}
                onInput={(e) => setEditNotes(e.currentTarget.value)}
              />
            </div>

            <PhotoPicker
              lang={lang}
              disabled={busy}
              items={[
                ...photos
                  .filter((m) => !removedMediaIds.includes(m.id))
                  .map((m) => ({
                    key: `existing-${m.id}`,
                    src: m.url,
                    onRemove: () =>
                      setRemovedMediaIds((prev) =>
                        prev.includes(m.id) ? prev : [...prev, m.id],
                      ),
                  })),
                ...addedPhotos.map((src, idx) => ({
                  key: `added-${idx}`,
                  src,
                  onRemove: () =>
                    setAddedPhotos((prev) => prev.filter((_, i) => i !== idx)),
                })),
              ]}
              onAddDataUrls={(newUrls) => {
                setErrorMsg(null);
                const existingCount = photos.filter(
                  (m) => !removedMediaIds.includes(m.id),
                ).length;
                const maxNew = Math.max(0, 5 - existingCount);
                setAddedPhotos((prev) => [...prev, ...newUrls].slice(0, maxNew));
              }}
              onError={(msg) => setErrorMsg(msg)}
            />

            <div className="form-actions">
              <button
                type="button"
                className="btn btn--secondary"
                disabled={busy}
                onClick={() => setEditing(false)}
              >
                {t(lang, 'common.cancel')}
              </button>
              <button type="submit" className="btn btn--primary" disabled={busy}>
                {busy ? t(lang, 'common.saving') : t(lang, 'form.saveChanges')}
              </button>
            </div>
          </form>
        )}
      </ModalDialog>

      <ModalDialog
        open={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        title={t(lang, 'detail.deleteTitle')}
        lang={lang}
        variant="modal"
      >
        <div className="confirm-stack">
          <p>{t(lang, 'detail.deleteConfirm', { title: gift.title })}</p>
          <div className="form-actions">
            <button
              type="button"
              className="btn btn--secondary"
              disabled={busy}
              onClick={() => setConfirmDeleteOpen(false)}
            >
              {t(lang, 'common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn--danger"
              disabled={busy}
              onClick={handleConfirmDelete}
            >
              {busy ? t(lang, 'common.deleting') : t(lang, 'detail.confirmDelete')}
            </button>
          </div>
        </div>
      </ModalDialog>

      <ModalDialog
        open={confirmGivenOpen}
        onClose={() => setConfirmGivenOpen(false)}
        title={t(lang, 'detail.givenTitle')}
        lang={lang}
        variant="modal"
      >
        <div className="confirm-stack">
          <p>{t(lang, 'detail.givenConfirm', { title: gift.title })}</p>
          <div className="field">
            <label htmlFor="reaction-note-input">{t(lang, 'detail.reactionNoteLabel')}</label>
            <input
              id="reaction-note-input"
              type="text"
              maxLength={500}
              placeholder={t(lang, 'detail.reactionNotePlaceholder')}
              value={reactionNote}
              onInput={(e) => setReactionNote(e.currentTarget.value)}
            />
          </div>
          <div className="form-actions">
            <button
              type="button"
              className="btn btn--secondary"
              disabled={busy}
              onClick={() => setConfirmGivenOpen(false)}
            >
              {t(lang, 'common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy}
              onClick={handleConfirmGiven}
            >
              {busy ? t(lang, 'common.saving') : `🎁 ${t(lang, 'detail.confirmGiven')}`}
            </button>
          </div>
        </div>
      </ModalDialog>
    </>
  );
}
