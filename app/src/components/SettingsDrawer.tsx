import { useEffect, useState } from 'preact/hooks';
import { updateSettings } from '../api.ts';
import { hapticNotification, hapticSelection } from '../telegram.ts';
import type { AppSettings, AutoCaptureMode, UserInfo } from '../types.ts';
import { ModalDialog } from './ModalDialog.tsx';

export interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  users: UserInfo[];
  onSaved: (settings: AppSettings) => void;
  onToast: (message: string) => void;
}

const CAPTURE_MODES: ReadonlyArray<{ value: AutoCaptureMode; label: string }> = [
  { value: 'prompt', label: 'Prompt' },
  { value: 'auto', label: 'Auto-save' },
  { value: 'off', label: 'Manual only' },
];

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
  open,
  onClose,
  settings,
  users,
  onSaved,
  onToast,
}: SettingsDrawerProps) {
  const [captureMode, setCaptureMode] = useState<AutoCaptureMode>(settings.auto_capture_mode);
  const [photoPrompt, setPhotoPrompt] = useState(settings.photo_prompt);
  const [currency, setCurrency] = useState(settings.default_currency);
  const [labels, setLabels] = useState<Record<string, string>>(settings.partner_labels);
  const [timezone, setTimezone] = useState(settings.timezone);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setCaptureMode(settings.auto_capture_mode);
      setPhotoPrompt(settings.photo_prompt);
      setCurrency(settings.default_currency);
      setLabels({ ...settings.partner_labels });
      setTimezone(settings.timezone);
      setErrorMsg(null);
    }
  }, [open, settings]);

  const handleSave = async (e: Event) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    try {
      const updated = await updateSettings({
        auto_capture_mode: captureMode,
        photo_prompt: photoPrompt,
        default_currency: currency,
        partner_labels: labels,
        timezone: timezone.trim(),
      });
      hapticNotification('success');
      onSaved(updated);
      onClose();
      onToast('Settings updated');
    } catch (err) {
      hapticNotification('error');
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalDialog open={open} onClose={onClose} title="Settings" variant="drawer">
      <form className="stack-form" onSubmit={handleSave}>
        {errorMsg !== null && (
          <div className="banner banner--error" role="alert">
            {errorMsg}
          </div>
        )}

        <div className="field">
          <span className="field__label">Group Auto-Capture</span>
          <span className="hint">
            How the bot reacts when links, forwards, or #gift messages are posted
          </span>
          <div className="segmented-tabs">
            {CAPTURE_MODES.map((mode) => (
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
            <strong>Photo Capture Prompts</strong>
            <div className="hint">Prompt to save photos sent in the couple group</div>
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
          <label htmlFor="cfg-currency">Default Currency</label>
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
            <span className="field__label">Partner Display Labels</span>
            <span className="hint">Optional custom nicknames shown on gift cards</span>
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
          <label htmlFor="cfg-timezone">Your Timezone</label>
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
            Cancel
          </button>
          <button type="submit" className="btn btn--primary" disabled={saving}>
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
