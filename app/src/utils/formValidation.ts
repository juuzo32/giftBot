let sharedAnnouncer: HTMLDivElement | null = null;
let announceTimer: ReturnType<typeof setTimeout> | undefined;
let announcedField: Element | null = null;

function getAnnouncer(): HTMLDivElement {
  if (sharedAnnouncer !== null && sharedAnnouncer.isConnected) {
    return sharedAnnouncer;
  }
  const el = document.createElement('div');
  el.setAttribute('aria-live', 'polite');
  el.className = 'visually-hidden';
  document.body.append(el);
  sharedAnnouncer = el;
  return el;
}

function linkError(el: HTMLElement, shown: boolean): void {
  const errorId = el.dataset.error;
  if (!errorId) {
    return;
  }
  const ids = (el.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter((id) => id.length > 0 && id !== errorId);
  if (shown) {
    ids.push(errorId);
  }
  if (ids.length > 0) {
    el.setAttribute('aria-describedby', ids.join(' '));
  } else {
    el.removeAttribute('aria-describedby');
  }
}

function spokenText(node: HTMLElement): string {
  const copy = node.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
  copy.querySelectorAll('[role="img"][aria-label]').forEach((n) => {
    n.replaceWith(`${n.getAttribute('aria-label')}: `);
  });
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function announceError(el: HTMLElement): void {
  const errorId = el.dataset.error;
  if (!errorId) {
    return;
  }
  const errorEl = document.getElementById(errorId);
  if (errorEl === null) {
    return;
  }
  const labels = (el as HTMLInputElement).labels;
  const labelText = labels && labels.length > 0 ? `${spokenText(labels[0])}: ` : '';
  const announcer = getAnnouncer();

  if (announceTimer !== undefined) {
    clearTimeout(announceTimer);
  }
  announcer.textContent = '';
  announcedField = el;
  announceTimer = setTimeout(() => {
    announcer.textContent = labelText + spokenText(errorEl);
  }, 500);
}

/**
 * Attaches modern :user-invalid validation ARIA synchronization, one polite live
 * region announcer, and a Safari/legacy :user-invalid fallback to a `<form>`.
 * Follows the `validate-input-after-interaction` guidance.
 */
export function attachFormValidation(form: HTMLFormElement): () => void {
  const supportsUserInvalid =
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('selector(:user-invalid)');

  const flagged = new WeakSet<HTMLElement>();
  const announced = new WeakSet<HTMLElement>();
  const fallbackState = new WeakMap<
    HTMLElement,
    { hasInteracted: boolean; hasBlurred: boolean }
  >();

  const syncControl = (target: EventTarget | null, announce = false): void => {
    if (!(target instanceof HTMLElement)) {
      return;
    }
    if (!target.matches('input, select, textarea')) {
      return;
    }

    const control = target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    if (control.validity.valid) {
      control.classList.remove('user-invalid-fallback');
    }
    const isInvalid =
      (supportsUserInvalid && control.matches(':user-invalid')) ||
      control.classList.contains('user-invalid-fallback');

    if (isInvalid) {
      if (announce && !announced.has(control)) {
        announceError(control);
        announced.add(control);
      }
      control.setAttribute('aria-invalid', 'true');
      linkError(control, true);
      flagged.add(control);
    } else if (flagged.has(control) || control.getAttribute('aria-invalid') !== 'true') {
      control.setAttribute('aria-invalid', 'false');
      linkError(control, false);
      flagged.delete(control);
      announced.delete(control);
      if (announcedField === control) {
        if (announceTimer !== undefined) {
          clearTimeout(announceTimer);
        }
        if (sharedAnnouncer !== null) {
          sharedAnnouncer.textContent = '';
        }
      }
    }
  };

  const updateFallbackState = (
    control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  ): void => {
    const valid = control.validity.valid;
    control.classList.toggle('user-invalid-fallback', !valid);
    control.classList.toggle('user-valid-fallback', valid);
  };

  // Start every field at aria-invalid="false" rather than leaving it unset.
  form.querySelectorAll('input, select, textarea').forEach((el) => {
    if (el instanceof HTMLElement) {
      el.setAttribute('aria-invalid', 'false');
      linkError(el, false);
    }
  });

  const onBlur = (e: Event): void => {
    const target = e.target;
    if (
      !supportsUserInvalid &&
      (target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLTextAreaElement)
    ) {
      const st = fallbackState.get(target) ?? { hasInteracted: false, hasBlurred: false };
      st.hasBlurred = true;
      fallbackState.set(target, st);
      if (st.hasInteracted) {
        updateFallbackState(target);
      }
    }
    syncControl(target, true);
  };

  const onInput = (e: Event): void => {
    const target = e.target;
    if (
      !supportsUserInvalid &&
      (target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLTextAreaElement)
    ) {
      const st = fallbackState.get(target) ?? { hasInteracted: false, hasBlurred: false };
      st.hasInteracted = true;
      fallbackState.set(target, st);
      if (st.hasBlurred) {
        updateFallbackState(target);
      }
    }
    if (target instanceof HTMLElement && target.hasAttribute('aria-invalid')) {
      syncControl(target, false);
    }
  };

  const onChange = (e: Event): void => {
    const target = e.target;
    if (
      !supportsUserInvalid &&
      (target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLTextAreaElement)
    ) {
      const st = fallbackState.get(target) ?? { hasInteracted: false, hasBlurred: false };
      st.hasInteracted = true;
      fallbackState.set(target, st);
      if (st.hasBlurred) {
        updateFallbackState(target);
      }
    }
    syncControl(target, true);
  };

  const onInvalid = (e: Event): void => {
    const target = e.target;
    if (target instanceof HTMLElement) {
      announced.add(target);
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLTextAreaElement
      ) {
        fallbackState.set(target, { hasInteracted: true, hasBlurred: true });
        updateFallbackState(target);
      }
      syncControl(target, false);
    }
  };

  const onReset = (): void => {
    setTimeout(() => {
      form.querySelectorAll('input, select, textarea').forEach((el) => {
        if (el instanceof HTMLElement) {
          fallbackState.delete(el);
          el.classList.remove('user-invalid-fallback', 'user-valid-fallback');
          flagged.delete(el);
          announced.delete(el);
          el.setAttribute('aria-invalid', 'false');
          linkError(el, false);
        }
      });
    });
  };

  form.addEventListener('blur', onBlur, true);
  form.addEventListener('input', onInput);
  form.addEventListener('change', onChange, true);
  form.addEventListener('invalid', onInvalid, true);
  form.addEventListener('reset', onReset, true);

  return () => {
    form.removeEventListener('blur', onBlur, true);
    form.removeEventListener('input', onInput);
    form.removeEventListener('change', onChange, true);
    form.removeEventListener('invalid', onInvalid, true);
    form.removeEventListener('reset', onReset, true);
  };
}
