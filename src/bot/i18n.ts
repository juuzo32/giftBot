import type { AppLanguage } from '../types.ts';

export interface BotNotificationStrings {
  newGiftAddedBy: (escapedName: string) => string;
  openGiftButton: string;
  sharedOwner: string;
  personalOwner: string;
  noPrice: string;
}

const NOTIFICATION_STRINGS: Record<AppLanguage, BotNotificationStrings> = {
  en: {
    newGiftAddedBy: (escapedName) => `A new gift was added by ${escapedName}`,
    openGiftButton: '🎁 Open the Gift',
    sharedOwner: '💑 Shared',
    personalOwner: '👤 Personal',
    noPrice: 'No price',
  },
  ro: {
    newGiftAddedBy: (escapedName) => `Un cadou nou a fost adăugat de ${escapedName}`,
    openGiftButton: '🎁 Deschide cadoul',
    sharedOwner: '💑 Comun',
    personalOwner: '👤 Personal',
    noPrice: 'Fără preț',
  },
  ru: {
    newGiftAddedBy: (escapedName) => `Новый подарок добавлен: ${escapedName}`,
    openGiftButton: '🎁 Открыть подарок',
    sharedOwner: '💑 Общий',
    personalOwner: '👤 Личный',
    noPrice: 'Без цены',
  },
};

export function parseUserLanguage(prefsJson: string | null | undefined): AppLanguage {
  if (typeof prefsJson !== 'string' || prefsJson.trim().length === 0) {
    return 'en';
  }
  try {
    const parsed = JSON.parse(prefsJson) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return 'en';
    }
    const lang = (parsed as Record<string, unknown>).language;
    if (lang === 'ro' || lang === 'ru') {
      return lang;
    }
    return 'en';
  } catch {
    return 'en';
  }
}

export function getBotNotificationStrings(language: AppLanguage): BotNotificationStrings {
  return NOTIFICATION_STRINGS[language];
}
