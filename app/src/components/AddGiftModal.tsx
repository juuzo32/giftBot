import { useEffect, useRef, useState } from 'preact/hooks';
import { createGift } from '../api.ts';
import { t } from '../i18n.ts';
import { hapticNotification, hapticSelection } from '../telegram.ts';
import type { AppLanguage, GiftItem, Priority, UserInfo } from '../types.ts';
import { getPartnerLabel, getPriorityMeta } from '../utils/format.ts';
import { attachFormValidation } from '../utils/formValidation.ts';
import { ModalDialog } from './ModalDialog.tsx';
import { PhotoPicker } from './PhotoPicker.tsx';

export interface AddGiftModalProps {
  lang: AppLanguage;
  open: boolean;
  onClose: () => void;
  defaultCurrency: string;
  partner: UserInfo | null;
  partnerLabels: Record<string, string>;
  onCreated: (gift: GiftItem) => void;
}

const CURRENCIES = ['MDL', 'EUR', 'USD', 'RON'] as const;
const PRIORITIES: readonly Priority[] = [1, 2, 3, 4];

export function AddGiftModal({
  lang,
  open,
  onClose,
  defaultCurrency,
  partner,
  partnerLabels,
  onCreated,
}: AddGiftModalProps) {
  const formRef = useRef<HTMLFormElement>(null);
  const [title, setTitle] = useState('');
  const [owner, setOwner] = useState<'mine' | 'partner' | 'shared'>('mine');
  const [hideFromPartner, setHideFromPartner] = useState(false);
  const [priority, setPriority] = useState<Priority>(3);
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState(defaultCurrency);
  const [url, setUrl] = useState('');
  const [notes, setNotes] = useState('');
  const [photos, setPhotos] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTitle('');
      setOwner('mine');
      setHideFromPartner(false);
      setPriority(3);
      setPrice('');
      setCurrency(defaultCurrency);
      setUrl('');
      setNotes('');
      setPhotos([]);
      setSubmitError(null);
    }
  }, [open, defaultCurrency]);

  useEffect(() => {
    if (!open || formRef.current === null) {
      return;
    }
    return attachFormValidation(formRef.current);
  }, [open]);

  const partnerName = partner
    ? getPartnerLabel(partner, partnerLabels)
    : t(lang, 'common.partnerNotJoined');

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    const form = formRef.current;
    if (form !== null && !form.checkValidity()) {
      const firstInvalid = form.querySelector(':invalid');
      if (firstInvalid instanceof HTMLElement) {
        firstInvalid.focus();
      }
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const created = await createGift({
        title: title.trim(),
        owner,
        visibility: owner === 'partner' && hideFromPartner ? 'secret' : 'group',
        priority,
        price: price.trim().length > 0 ? price.trim() : null,
        currency: price.trim().length > 0 ? currency : null,
        url: url.trim().length > 0 ? url.trim() : null,
        notes: notes.trim().length > 0 ? notes.trim() : null,
        photos: photos.length > 0 ? photos : undefined,
      });
      hapticNotification('success');
      onCreated(created);
      onClose();
    } catch (err) {
      hapticNotification('error');
      setSubmitError(err instanceof Error ? err.message : t(lang, 'form.saveGiftError'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={t(lang, 'form.addGiftTitle')}
      lang={lang}
      variant="modal"
    >
      <form ref={formRef} className="stack-form" onSubmit={handleSubmit} noValidate>
        {submitError !== null && (
          <div className="banner banner--error" role="alert">
            {submitError}
          </div>
        )}

        <div className="field">
          <label htmlFor="add-title">{t(lang, 'form.titleLabel')}</label>
          <span id="add-title-hint" className="hint">
            {t(lang, 'form.titleHintAdd')}
          </span>
          <input
            id="add-title"
            name="title"
            type="text"
            required
            maxLength={200}
            aria-describedby="add-title-hint"
            data-error="add-title-error"
            placeholder={t(lang, 'form.titlePlaceholder')}
            value={title}
            onInput={(e) => setTitle(e.currentTarget.value)}
          />
          <div id="add-title-error" className="error-msg">
            <span role="img" aria-label={t(lang, 'common.error')}>
              ❌
            </span>{' '}
            {t(lang, 'form.titleError')}
          </div>
        </div>

        <div className="field">
          <span className="field__label">{t(lang, 'form.forWho')}</span>
          <div className="segmented-tabs">
            <button
              type="button"
              className={`segmented-tab${owner === 'mine' ? ' is-active' : ''}`}
              onClick={() => {
                hapticSelection();
                setOwner('mine');
                setHideFromPartner(false);
              }}
            >
              👤 {t(lang, 'owner.mine')}
            </button>
            <button
              type="button"
              disabled={partner === null}
              className={`segmented-tab${owner === 'partner' ? ' is-active' : ''}`}
              onClick={() => {
                hapticSelection();
                setOwner('partner');
              }}
            >
              {partnerName}
            </button>
            <button
              type="button"
              className={`segmented-tab${owner === 'shared' ? ' is-active' : ''}`}
              onClick={() => {
                hapticSelection();
                setOwner('shared');
                setHideFromPartner(false);
              }}
            >
              💑 {t(lang, 'owner.shared')}
            </button>
          </div>
        </div>

        {owner === 'partner' && partner !== null && (
          <label className="toggle-row">
            <div>
              <strong>🤫 {t(lang, 'form.hideFrom', { name: partnerName })}</strong>
              <div className="hint">{t(lang, 'form.hideFromHint')}</div>
            </div>
            <input
              type="checkbox"
              checked={hideFromPartner}
              onChange={(e) => {
                hapticSelection();
                setHideFromPartner(e.currentTarget.checked);
              }}
            />
          </label>
        )}

        <div className="field">
          <span className="field__label">{t(lang, 'form.priorityLabel')}</span>
          <div className="priority-grid">
            {PRIORITIES.map((p) => {
              const meta = getPriorityMeta(p, lang);
              return (
                <button
                  key={p}
                  type="button"
                  className={`chip${priority === p ? ' is-active' : ''}`}
                  aria-pressed={priority === p}
                  aria-label={meta.label}
                  title={meta.label}
                  onClick={() => {
                    hapticSelection();
                    setPriority(p);
                  }}
                >
                  {meta.emoji}
                </button>
              );
            })}
          </div>
        </div>

        <div className="field-row">
          <div className="field field--grow">
            <label htmlFor="add-price">{t(lang, 'form.priceLabel')}</label>
            <span id="add-price-hint" className="hint">
              {t(lang, 'form.priceHintAdd')}
            </span>
            <input
              id="add-price"
              name="price"
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              aria-describedby="add-price-hint"
              data-error="add-price-error"
              placeholder="0"
              value={price}
              onInput={(e) => setPrice(e.currentTarget.value)}
            />
            <div id="add-price-error" className="error-msg">
              <span role="img" aria-label={t(lang, 'common.error')}>
                ❌
              </span>{' '}
              {t(lang, 'form.priceErrorAdd')}
            </div>
          </div>

          <div className="field field--currency">
            <label htmlFor="add-currency">{t(lang, 'form.currencyLabel')}</label>
            <span className="hint" aria-hidden="true">
              ISO
            </span>
            <select
              id="add-currency"
              value={currency}
              onChange={(e) => setCurrency(e.currentTarget.value)}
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
          <label htmlFor="add-url">{t(lang, 'form.linkLabel')}</label>
          <span id="add-url-hint" className="hint">
            {t(lang, 'form.linkHint')}
          </span>
          <input
            id="add-url"
            name="url"
            type="url"
            aria-describedby="add-url-hint"
            data-error="add-url-error"
            placeholder="https://example.com/product"
            value={url}
            onInput={(e) => setUrl(e.currentTarget.value)}
          />
          <div id="add-url-error" className="error-msg">
            <span role="img" aria-label={t(lang, 'common.error')}>
              ❌
            </span>{' '}
            {t(lang, 'form.linkError')}
          </div>
        </div>

        <div className="field">
          <label htmlFor="add-notes">{t(lang, 'form.notesLabel')}</label>
          <span id="add-notes-hint" className="hint">
            {t(lang, 'form.notesHintAdd')}
          </span>
          <textarea
            id="add-notes"
            name="notes"
            rows={3}
            maxLength={2000}
            aria-describedby="add-notes-hint"
            placeholder={t(lang, 'form.notesPlaceholder')}
            value={notes}
            onInput={(e) => setNotes(e.currentTarget.value)}
          />
        </div>

        <PhotoPicker
          lang={lang}
          disabled={submitting}
          items={photos.map((src, idx) => ({
            key: `new-${idx}`,
            src,
            onRemove: () => setPhotos((prev) => prev.filter((_, i) => i !== idx)),
          }))}
          onAddDataUrls={(added) => {
            setSubmitError(null);
            setPhotos((prev) => [...prev, ...added].slice(0, 5));
          }}
          onError={(msg) => setSubmitError(msg)}
        />

        <div className="form-actions">
          <button
            type="button"
            className="btn btn--secondary"
            onClick={onClose}
            disabled={submitting}
          >
            {t(lang, 'common.cancel')}
          </button>
          <button type="submit" className="btn btn--primary" disabled={submitting}>
            {submitting ? t(lang, 'common.saving') : t(lang, 'form.saveGift')}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
