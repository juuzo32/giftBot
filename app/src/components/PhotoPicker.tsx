import { useRef, useState } from 'preact/hooks';
import { t } from '../i18n.ts';
import { hapticSelection } from '../telegram.ts';
import type { AppLanguage } from '../types.ts';
import { compressImageFileToDataUrl } from '../utils/imageUpload.ts';

export interface PhotoPickerItem {
  key: string;
  src: string;
  onRemove: () => void;
}

export interface PhotoPickerProps {
  lang: AppLanguage;
  items: ReadonlyArray<PhotoPickerItem>;
  maxPhotos?: number;
  disabled?: boolean;
  onAddDataUrls: (dataUrls: string[]) => void;
  onError: (message: string) => void;
}

export function PhotoPicker({
  lang,
  items,
  maxPhotos = 5,
  disabled = false,
  onAddDataUrls,
  onError,
}: PhotoPickerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [processing, setProcessing] = useState(false);

  const remainingSlots = Math.max(0, maxPhotos - items.length);

  const handleFilesSelected = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const files = input.files;
    if (!files || files.length === 0) {
      return;
    }

    const selected = Array.from(files).slice(0, remainingSlots);
    input.value = '';
    if (selected.length === 0) {
      onError(t(lang, 'form.photoLimitHint', { max: maxPhotos }));
      return;
    }

    setProcessing(true);
    try {
      const converted: string[] = [];
      for (const file of selected) {
        converted.push(await compressImageFileToDataUrl(file));
      }
      if (converted.length > 0) {
        onAddDataUrls(converted);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : t(lang, 'form.photoErrorInvalid'));
    } finally {
      setProcessing(false);
    }
  };

  return (
    <div className="field">
      <span className="field__label">{t(lang, 'form.photosLabel')}</span>
      <span className="hint">{t(lang, 'form.photosHint', { max: maxPhotos })}</span>

      <div className="photo-picker-grid">
        {items.map((item) => (
          <div key={item.key} className="photo-thumb">
            <img src={item.src} alt="" className="photo-thumb__img" />
            <button
              type="button"
              className="photo-thumb__remove"
              aria-label={t(lang, 'form.removePhotoAria')}
              disabled={disabled || processing}
              onClick={() => {
                hapticSelection();
                item.onRemove();
              }}
            >
              ✕
            </button>
          </div>
        ))}

        {remainingSlots > 0 && (
          <button
            type="button"
            className="photo-add-btn"
            disabled={disabled || processing}
            onClick={() => {
              hapticSelection();
              inputRef.current?.click();
            }}
          >
            <span aria-hidden="true">📷</span>
            <span>
              {processing ? t(lang, 'form.processingPhotos') : t(lang, 'form.addPhotoBtn')}
            </span>
          </button>
        )}
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        className="visually-hidden"
        onChange={handleFilesSelected}
      />
    </div>
  );
}
