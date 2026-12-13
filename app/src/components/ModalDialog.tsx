import { useEffect, useId, useRef } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { t } from '../i18n.ts';
import type { AppLanguage } from '../types.ts';

export interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  lang?: AppLanguage;
  variant?: 'sheet' | 'modal' | 'drawer';
  headerExtra?: ComponentChildren;
  children: ComponentChildren;
}

export function ModalDialog({
  open,
  onClose,
  title,
  lang = 'en',
  variant = 'modal',
  headerExtra,
  children,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) {
      return;
    }

    const handleClose = (): void => {
      onCloseRef.current();
    };
    dialog.addEventListener('close', handleClose);

    // Fallback for browsers (e.g. Safari) without declarative `closedby="any"` support.
    let handleBackdropClick: ((event: MouseEvent) => void) | null = null;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      handleBackdropClick = (event: MouseEvent) => {
        if (event.target !== dialog) {
          return;
        }
        const rect = dialog.getBoundingClientRect();
        const isDialogContent =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!isDialogContent) {
          dialog.close();
        }
      };
      dialog.addEventListener('click', handleBackdropClick);
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      if (handleBackdropClick !== null) {
        dialog.removeEventListener('click', handleBackdropClick);
      }
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) {
      return;
    }
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  if (!open) {
    return null;
  }

  return (
    <dialog
      ref={dialogRef}
      className={`dialog dialog--${variant}`}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dialog__surface">
        <header className="dialog__header">
          <h2 id={titleId} className="dialog__title">
            {title}
          </h2>
          <div className="dialog__header-actions">
            {headerExtra}
            <button
              type="button"
              className="icon-btn"
              aria-label={t(lang, 'common.close')}
              onClick={() => dialogRef.current?.close()}
            >
              ✕
            </button>
          </div>
        </header>
        <div className="dialog__body">{children}</div>
      </div>
    </dialog>
  );
}
