import { useEffect, useRef, useState } from 'preact/hooks';
import {
  deleteGift,
  markGiftGiven,
  mutateGiftClaim,
  updateGift,
} from '../api.ts';
import {
  hapticImpact,
  hapticNotification,
  hapticSelection,
  openExternalLink,
  openTelegramUrl,
} from '../telegram.ts';
import type {
  GiftItem,
  MiniAppMode,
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

export interface GiftDetailSheetProps {
  gift: GiftItem | null;
  onClose: () => void;
  mode: MiniAppMode;
  botUsername: string;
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
  gift,
  onClose,
  mode,
  botUsername,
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
  const ownerLabel = resolveOwnerLabel(gift, currentUserId, users, partnerLabels);
  const partnerName = partner
    ? getPartnerLabel(partner, partnerLabels)
    : 'Partner (not joined yet)';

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
      onToast(`Priority set to ${getPriorityMeta(nextPriority).shortLabel}`);
    } catch (err) {
      hapticNotification('error');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update priority');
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
      });
      hapticNotification('success');
      setEditing(false);
      onUpdated(updated);
      onToast('Gift updated');
    } catch (err) {
      hapticNotification('error');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save changes');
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
      onToast('Gift deleted');
    } catch (err) {
      hapticNotification('error');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete gift');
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
      if (action === 'claim') onToast('Gift claimed secretly');
      if (action === 'purchase') onToast('Marked as purchased');
      if (action === 'release') onToast('Claim released');
    } catch (err) {
      hapticNotification('error');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update claim');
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
      onToast('Secret note saved');
    } catch (err) {
      hapticNotification('error');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save secret note');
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
      onToast('Marked as given!');
    } catch (err) {
      hapticNotification('error');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to mark as given');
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
    : 'Partner';

  return (
    <>
      <ModalDialog
        open={gift !== null}
        onClose={onClose}
        title={editing ? 'Edit Gift' : gift.title}
        variant="sheet"
        headerExtra={
          !editing && (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => setEditing(true)}
            >
              ✏️ Edit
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
              <div className="carousel" aria-label="Gift photos">
                <div className="carousel__frame">
                  <img
                    src={photos[clampedSlide].url}
                    alt={`${gift.title} (${clampedSlide + 1} of ${photos.length})`}
                    className="carousel__img"
                  />
                  {photos.length > 1 && (
                    <>
                      <button
                        type="button"
                        className="carousel__nav carousel__nav--prev"
                        aria-label="Previous photo"
                        disabled={clampedSlide === 0}
                        onClick={() => setSlideIndex((i) => Math.max(0, i - 1))}
                      >
                        ‹
                      </button>
                      <button
                        type="button"
                        className="carousel__nav carousel__nav--next"
                        aria-label="Next photo"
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
                        aria-label={`View photo ${idx + 1}`}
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
                💰 {formatPrice(gift.price_minor, gift.currency, defaultCurrency)}
              </span>
              {gift.media.length > 0 && photos.length === 0 && (
                <span className="badge">📎 {gift.media.length} attachment</span>
              )}
            </div>

            {gift.url !== null && (
              <button
                type="button"
                className="link-card"
                onClick={() => openExternalLink(gift.url!)}
              >
                <span>🔗 {formatUrlHost(gift.url)}</span>
                <span className="link-card__cta">Open ↗</span>
              </button>
            )}

            {gift.notes !== null && (
              <div className="detail-notes">
                <div className="detail-section-label">Notes</div>
                <p className="detail-notes__text">{gift.notes}</p>
              </div>
            )}

            <div className="detail-section">
              <div className="detail-section-label">Priority</div>
              <div className="priority-grid">
                {PRIORITIES.map((p) => {
                  const meta = getPriorityMeta(p);
                  const active = gift.priority === p;
                  return (
                    <button
                      key={p}
                      type="button"
                      disabled={busy}
                      className={`chip${active ? ' is-active' : ''}`}
                      aria-pressed={active}
                      onClick={() => handlePriorityTap(p)}
                    >
                      {meta.emoji} {meta.shortLabel}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Server-enforced Secret Shop section */}
            <div className="secret-box">
              {mode === 'group' ? (
                <>
                  <div className="secret-box__title">🔒 Secret Claiming</div>
                  <p className="secret-box__desc">
                    Claim status is hidden in group mode so surprises never get spoiled.
                  </p>
                  <button
                    type="button"
                    className="btn btn--primary btn--full"
                    onClick={() =>
                      openTelegramUrl(`https://t.me/${botUsername}?start=item_${gift.id}`)
                    }
                  >
                    🔒 Open in Private DM to Claim
                  </button>
                </>
              ) : !gift.canClaim ? (
                <>
                  <div className="secret-box__title">🤫 Your Wishlist Item</div>
                  <p className="secret-box__desc">
                    Claim status is hidden on your own items so surprises stay secret.
                  </p>
                </>
              ) : (
                <>
                  <div className="secret-box__title">🛍️ Secret Shop</div>
                  {gift.owner_type === 'shared' && (
                    <p className="secret-box__notice">
                      💑 Shared gift: claim status is visible to both partners in DM to prevent duplicate purchases.
                    </p>
                  )}

                  {gift.status === 'gifted' ? (
                    <p className="secret-box__desc">🎁 Marked as given.</p>
                  ) : gift.claim === null || gift.claim === undefined ? (
                    <div className="secret-actions">
                      <button
                        type="button"
                        disabled={busy}
                        className="btn btn--primary"
                        onClick={() => handleClaimAction('claim')}
                      >
                        👀 Claim
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        className="btn btn--secondary"
                        onClick={() => handleClaimAction('purchase')}
                      >
                        🛍️ Mark Purchased
                      </button>
                    </div>
                  ) : claimedByMe ? (
                    <div className="secret-claimed-panel">
                      <div className="secret-status-pill">
                        {gift.claim.state === 'purchased'
                          ? '🛍️ Purchased by you'
                          : '👀 Claimed by you'}
                      </div>
                      <div className="secret-actions">
                        {gift.claim.state === 'claimed' && (
                          <button
                            type="button"
                            disabled={busy}
                            className="btn btn--primary"
                            onClick={() => handleClaimAction('purchase')}
                          >
                            🛍️ Mark Purchased
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          className="btn btn--secondary"
                          onClick={() => setConfirmGivenOpen(true)}
                        >
                          🎁 Mark Given
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          className="btn btn--ghost"
                          onClick={() => handleClaimAction('release')}
                        >
                          ↩️ Release
                        </button>
                      </div>

                      <form className="secret-note-form" onSubmit={handleSaveSecretNote}>
                        <label htmlFor="secret-note-input">
                          📝 Private Buyer Note (visible only to you)
                        </label>
                        <textarea
                          id="secret-note-input"
                          rows={2}
                          maxLength={1000}
                          placeholder="Store, promo code, hiding spot..."
                          value={secretNoteDraft}
                          onInput={(e) => setSecretNoteDraft(e.currentTarget.value)}
                        />
                        <button
                          type="submit"
                          disabled={busy}
                          className="btn btn--secondary btn--sm"
                        >
                          Save Secret Note
                        </button>
                      </form>
                    </div>
                  ) : (
                    <p className="secret-box__desc">
                      {gift.claim.state === 'purchased' ? '🛍️ Purchased' : '👀 Claimed'} by{' '}
                      <strong>{partnerClaimerLabel}</strong>.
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
                🗑️ Delete Gift
              </button>
            </div>
          </div>
        ) : (
          <form ref={editFormRef} className="stack-form" onSubmit={handleSaveEdit} noValidate>
            <div className="field">
              <label htmlFor="edit-title">Title *</label>
              <span id="edit-title-hint" className="hint">
                Required gift name (up to 200 characters)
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
                <span role="img" aria-label="Error">
                  ❌
                </span>{' '}
                Enter a gift title (1–200 characters).
              </div>
            </div>

            <div className="field">
              <span className="field__label">Owner</span>
              <div className="segmented-tabs">
                <button
                  type="button"
                  className={`segmented-tab${editOwner === 'mine' ? ' is-active' : ''}`}
                  onClick={() => setEditOwner('mine')}
                >
                  👤 Mine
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
                  💑 Shared
                </button>
              </div>
            </div>

            <div className="field-row">
              <div className="field field--grow">
                <label htmlFor="edit-price">Price</label>
                <span id="edit-price-hint" className="hint">
                  Leave empty to clear price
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
                  <span role="img" aria-label="Error">
                    ❌
                  </span>{' '}
                  Enter a non-negative price.
                </div>
              </div>

              <div className="field field--currency">
                <label htmlFor="edit-currency">Currency</label>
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
              <label htmlFor="edit-url">Link</label>
              <span id="edit-url-hint" className="hint">
                Must start with https:// or http://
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
                <span role="img" aria-label="Error">
                  ❌
                </span>{' '}
                Enter a valid URL starting with https:// or http://.
              </div>
            </div>

            <div className="field">
              <label htmlFor="edit-notes">Notes</label>
              <span id="edit-notes-hint" className="hint">
                Size, color, store, or details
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

            <div className="form-actions">
              <button
                type="button"
                className="btn btn--secondary"
                disabled={busy}
                onClick={() => setEditing(false)}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn--primary" disabled={busy}>
                {busy ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        )}
      </ModalDialog>

      <ModalDialog
        open={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        title="Delete Gift?"
        variant="modal"
      >
        <div className="confirm-stack">
          <p>
            Permanently delete <strong>{gift.title}</strong> from the gift list?
          </p>
          <div className="form-actions">
            <button
              type="button"
              className="btn btn--secondary"
              disabled={busy}
              onClick={() => setConfirmDeleteOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--danger"
              disabled={busy}
              onClick={handleConfirmDelete}
            >
              {busy ? 'Deleting...' : 'Confirm Delete'}
            </button>
          </div>
        </div>
      </ModalDialog>

      <ModalDialog
        open={confirmGivenOpen}
        onClose={() => setConfirmGivenOpen(false)}
        title="Mark as Given?"
        variant="modal"
      >
        <div className="confirm-stack">
          <p>
            Move <strong>{gift.title}</strong> to gifted history? Your private buyer note will never be shared.
          </p>
          <div className="field">
            <label htmlFor="reaction-note-input">Optional public reaction note</label>
            <input
              id="reaction-note-input"
              type="text"
              maxLength={500}
              placeholder="e.g. Loved it!"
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
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy}
              onClick={handleConfirmGiven}
            >
              {busy ? 'Saving...' : '🎁 Confirm Given'}
            </button>
          </div>
        </div>
      </ModalDialog>
    </>
  );
}
