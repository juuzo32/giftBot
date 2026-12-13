interface TelegramBackButton {
  show: () => void;
  hide: () => void;
  onClick: (cb: () => void) => void;
  offClick: (cb: () => void) => void;
}

interface TelegramHapticFeedback {
  impactOccurred: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void;
  notificationOccurred: (type: 'error' | 'success' | 'warning') => void;
  selectionChanged: () => void;
}

interface TelegramWebAppInstance {
  initData?: string;
  initDataUnsafe?: { start_param?: string };
  colorScheme?: 'light' | 'dark';
  ready: () => void;
  expand: () => void;
  openLink?: (url: string) => void;
  openTelegramLink?: (url: string) => void;
  BackButton?: TelegramBackButton;
  HapticFeedback?: TelegramHapticFeedback;
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebAppInstance;
    };
  }
}

function getWebApp(): TelegramWebAppInstance | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return window.Telegram?.WebApp ?? null;
}

export function initTelegramWebApp(): void {
  const wa = getWebApp();
  if (wa === null) {
    return;
  }
  wa.ready();
  wa.expand();
  if (wa.colorScheme === 'dark' || wa.colorScheme === 'light') {
    document.documentElement.dataset.tgScheme = wa.colorScheme;
  }
}

export function getInitData(): string {
  const wa = getWebApp();
  return wa?.initData ?? '';
}

export function getStartParam(): string | null {
  const raw = getWebApp()?.initDataUnsafe?.start_param?.trim();
  return raw ? raw : null;
}

export function hapticSelection(): void {
  getWebApp()?.HapticFeedback?.selectionChanged();
}

export function hapticImpact(style: 'light' | 'medium' | 'heavy' = 'light'): void {
  getWebApp()?.HapticFeedback?.impactOccurred(style);
}

export function hapticNotification(type: 'success' | 'error' | 'warning'): void {
  getWebApp()?.HapticFeedback?.notificationOccurred(type);
}

export function openExternalLink(url: string): void {
  const wa = getWebApp();
  if (wa?.openLink) {
    wa.openLink(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function openTelegramUrl(url: string): void {
  const wa = getWebApp();
  if (wa?.openTelegramLink) {
    wa.openTelegramLink(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function syncBackButton(
  visible: boolean,
  onBack: () => void,
): () => void {
  const backButton = getWebApp()?.BackButton;
  if (!backButton) {
    return () => {};
  }
  if (!visible) {
    backButton.hide();
    return () => {};
  }

  backButton.onClick(onBack);
  backButton.show();
  return () => {
    backButton.offClick(onBack);
    backButton.hide();
  };
}
