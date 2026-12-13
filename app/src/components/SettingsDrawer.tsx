import { useEffect, useState } from 'preact/hooks';
import { updateSettings } from '../api.ts';
import { SUPPORTED_LANGUAGES, t } from '../i18n.ts';
import { hapticNotification, hapticSelection } from '../telegram.ts';
import type { AppLanguage, AppSettings, AutoCaptureMode, UserInfo } from '../types.ts';
import { ModalDialog } from './ModalDialog.tsx';

export interface SettingsDrawerProps {
  lang: AppLanguage;
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  users: UserInfo[];
  onSaved: (settings: AppSettings) => void;
  onToast: (message: string) => void;
}

const CURRENCIES = ['MDL', 'EUR', 'USD', 'RON'] as const;
const TIMEZONE_PRESETS = [
  'Europe/Chisinau',
  'Europe/Bucharest',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'UTC',
] as const;

export function SettingsDrawer({
  lang,
  open,
  onClose,
  settings,
  users,
  onSaved,
  onToast,
}: SettingsDrawerProps) {
  const [language, setLanguage] = useState<AppLanguage>(settings.language);
  const [captureMode, setCaptureMode] = useState<AutoCaptureMode>(settings.auto_capture_mode);
  const [photoPrompt, setPhotoPrompt] = useState(settings.photo_prompt);
  const [currency, setCurrency] = useState(settings.default_currency);
  const [labels, setLabels] = useState<Record<string, string>>(settings.partner_labels);
  const [timezone, setTimezone] = useState(settings.timezone);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setLanguage(settings.language);
      setCaptureMode(settings.auto_capture_mode);
      setPhotoPrompt(settings.photo_prompt);
      setCurrency(settings.default_currency);
      setLabels({ ...settings.partner_labels });
      setTimezone(settings.timezone);
      setErrorMsg(null);
    }
  }, [open, settings]);

  const captureModes: ReadonlyArray<{ value: AutoCaptureMode; label: string }> = [
    { value: 'prompt', label: t(lang, 'settings.capturePrompt') },
    { value: 'auto', label: t(lang, 'settings.captureAuto') },
    { value: 'off', label: t(lang, 'settings.captureOff') },
  ];

  const handleSave = async (e: Event) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    try {
      const updated = await updateSettings({
        language,
        auto_capture_mode: captureMode,
        photo_prompt: photoPrompt,
        default_currency: currency,
        partner_labels: labels,
        timezone: timezone.trim(),
      });
      hapticNotification('success');
      onSaved(updated);
      onClose();
      onToast(t(updated.language, 'toast.settingsUpdated'));
    } catch (err) {
      hapticNotification('error');
      setErrorMsg(err instanceof Error ? err.message : t(lang, 'settings.saveError'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={t(lang, 'settings.title')}
      lang={lang}
      variant="drawer"
    >
      <form className="stack-form" onSubmit={handleSave}>
        {errorMsg !== null && (
          <div className="banner banner--error" role="alert">
            {errorMsg}
          </div>
        )}

        <div className="field">
          <span className="field__label">{t(lang, 'settings.languageLabel')}</span>
          <div className="segmented-tabs">
            {SUPPORTED_LANGUAGES.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`segmented-tab${language === option.value ? ' is-active' : ''}`}
                onClick={() => {
                  hapticSelection();
                  setLanguage(option.value);
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <span className="field__label">{t(lang, 'settings.autoCaptureLabel')}</span>
          <span className="hint">{t(lang, 'settings.autoCaptureHint')}</span>
          <div className="segmented-tabs">
            {captureModes.map((mode) => (
              <button
                key={mode.value}
                type="button"
                className={`segmented-tab${captureMode === mode.value ? ' is-active' : ''}`}
                onClick={() => {
                  hapticSelection();
                  setCaptureMode(mode.value);
                }}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>

        <label className="toggle-row">
          <div>
            <strong>{t(lang, 'settings.photoPromptLabel')}</strong>
            <div className="hint">{t(lang, 'settings.photoPromptHint')}</div>
          </div>
          <input
            type="checkbox"
            checked={photoPrompt}
            onChange={(e) => {
              hapticSelection();
              setPhotoPrompt(e.currentTarget.checked);
            }}
          />
        </label>

        <div className="field">
          <label htmlFor="cfg-currency">{t(lang, 'settings.defaultCurrencyLabel')}</label>
          <select
            id="cfg-currency"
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

        {users.length > 0 && (
          <div className="field">
            <span className="field__label">{t(lang, 'settings.partnerLabelsLabel')}</span>
            <span className="hint">{t(lang, 'settings.partnerLabelsHint')}</span>
            <div className="labels-stack">
              {users.map((u) => {
                const key = String(u.user_id);
                return (
                  <div key={u.user_id} className="label-row">
                    <label htmlFor={`label-${u.user_id}`}>{u.display_name}</label>
                    <input
                      id={`label-${u.user_id}`}
                      type="text"
                      maxLength={40}
                      placeholder={u.display_name}
                      value={labels[key] ?? ''}
                      onInput={(e) => {
                        const val = e.currentTarget.value;
                        setLabels((prev) => ({ ...prev, [key]: val }));
                      }}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="field">
          <label htmlFor="cfg-timezone">{t(lang, 'settings.timezoneLabel')}</label>
          <input
            id="cfg-timezone"
            type="text"
            list="tz-presets"
            required
            value={timezone}
            onInput={(e) => setTimezone(e.currentTarget.value)}
          />
          <datalist id="tz-presets">
            {TIMEZONE_PRESETS.map((tz) => (
              <option key={tz} value={tz} />
            ))}
          </datalist>
        </div>

        <div className="form-actions">
          <button
            type="button"
            className="btn btn--secondary"
            disabled={saving}
            onClick={onClose}
          >
            {t(lang, 'common.cancel')}
          </button>
          <button type="submit" className="btn btn--primary" disabled={saving}>
            {saving ? t(lang, 'common.saving') : t(lang, 'settings.save')}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
