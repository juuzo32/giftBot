import type { AppLanguage } from './types.ts';

export const SUPPORTED_LANGUAGES: ReadonlyArray<{ value: AppLanguage; label: string }> = [
  { value: 'en', label: 'English' },
  { value: 'ro', label: 'Română' },
  { value: 'ru', label: 'Русский' },
];

const EN = {
  // App shell & navigation
  'app.title': 'Gift Gallery',
  'app.addGift': '+ Add Gift',
  'app.settings': 'Settings',
  'app.loading': 'Loading Gift Gallery...',
  'app.authFallbackError': 'Unable to authenticate with Telegram Mini App.',
  'app.openInTelegram': 'Open in Telegram',
  'app.openInTelegramDesc': 'This Mini App must be opened from your Telegram Gift Bot.',
  'app.primaryTabs': 'Primary tabs',
  'app.tabGallery': 'Gallery',
  'app.tabMyClaims': 'My Claims ({count})',

  // Gallery
  'gallery.loading': 'Loading gifts...',
  'gallery.loadError': 'Failed to load gifts',
  'gallery.claimedLoadError': 'Failed to load claimed gifts',
  'gallery.emptyTitle': 'No gifts here yet',
  'gallery.emptyHint': 'Tap {action} or drop a link or photo in your couple group chat.',

  // Common
  'common.close': 'Close',
  'common.cancel': 'Cancel',
  'common.saving': 'Saving...',
  'common.deleting': 'Deleting...',
  'common.error': 'Error',
  'common.all': 'All',
  'common.noPrice': 'No price',
  'common.partner': 'Partner',
  'common.partnerNotJoined': 'Partner (not joined yet)',
  'common.partnerPossessive': "Partner's",

  // Priorities
  'priority.1': 'Must-Have',
  'priority.2': 'High',
  'priority.3': 'Medium',
  'priority.4': 'Someday',

  // Owner labels
  'owner.shared': 'Shared',
  'owner.mine': 'Mine',
  'owner.partner': 'Partner',
  'owner.personal': 'Personal',

  // Sort options
  'sort.priority': 'Priority',
  'sort.priceAsc': 'Price ↑',
  'sort.priceDesc': 'Price ↓',
  'sort.newest': 'Newest',
  'sort.tooltip': 'Sort: {label}',

  // FilterBar
  'filter.sectionLabel': 'Filters and sorting',
  'filter.searchLabel': 'Search gifts',
  'filter.searchPlaceholder': 'Search gifts, notes, or links...',
  'filter.clearSearch': 'Clear search',
  'filter.ownerListLabel': 'Wishlist owner',
  'filter.ownerAll': 'All',
  'filter.ownerMine': 'Mine',
  'filter.ownerShared': 'Shared',
  'filter.priorityLabel': 'Priority filter',

  // GiftCard & Gift badges
  'gift.bought': 'Bought',
  'gift.claimed': 'Claimed',
  'gift.purchased': 'Purchased',
  'gift.photosCount': '{count} photos',
  'gift.hiddenFrom': 'Hidden from {name}',
  'gift.attachmentsCount': '{count} attachment',

  // Add / Edit Gift form
  'form.addGiftTitle': 'Add Gift',
  'form.editGiftTitle': 'Edit Gift',
  'form.titleLabel': 'Title *',
  'form.titleHintAdd': 'What is the gift? (up to 200 characters)',
  'form.titleHintEdit': 'Required gift name (up to 200 characters)',
  'form.titlePlaceholder': 'e.g. Ceramic pour-over kettle',
  'form.titleError': 'Enter a gift title (1–200 characters).',
  'form.forWho': 'For who?',
  'form.ownerLabel': 'Owner',
  'form.hideFrom': 'Hide from {name}',
  'form.hideFromHint': "Only you will see this gift idea so you don't forget it",
  'form.priorityLabel': 'Priority',
  'form.priceLabel': 'Price',
  'form.priceHintAdd': 'Optional amount (e.g. 450 or 49.99)',
  'form.priceHintEdit': 'Leave empty to clear price',
  'form.priceErrorAdd': 'Enter a non-negative price (e.g. 450 or 49.99).',
  'form.priceErrorEdit': 'Enter a non-negative price.',
  'form.currencyLabel': 'Currency',
  'form.linkLabel': 'Link',
  'form.linkHint': 'Must start with https:// or http://',
  'form.linkError': 'Enter a valid URL starting with https:// or http://.',
  'form.notesLabel': 'Notes',
  'form.notesHintAdd': 'Color, size, store, or details',
  'form.notesHintEdit': 'Size, color, store, or details',
  'form.notesPlaceholder': 'Optional notes...',
  'form.saveGift': 'Save Gift',
  'form.saveChanges': 'Save Changes',
  'form.saveGiftError': 'Failed to save gift',
  'form.saveChangesError': 'Failed to save changes',

  // GiftDetailSheet
  'detail.edit': 'Edit',
  'detail.photosLabel': 'Gift photos',
  'detail.photoAlt': '{title} ({current} of {total})',
  'detail.prevPhoto': 'Previous photo',
  'detail.nextPhoto': 'Next photo',
  'detail.viewPhoto': 'View photo {index}',
  'detail.openLink': 'Open ↗',
  'detail.notes': 'Notes',
  'detail.priority': 'Priority',
  'detail.yourWishlistTitle': 'Your Wishlist Item',
  'detail.yourWishlistDesc': 'Claim status is hidden so surprises stay secret.',
  'detail.secretShopTitle': 'Secret Shop',
  'detail.sharedNotice':
    'Shared gift: claim status is visible to both partners to prevent duplicate purchases.',
  'detail.markedAsGiven': 'Marked as given.',
  'detail.claim': 'Claim',
  'detail.markPurchased': 'Mark Purchased',
  'detail.purchasedByYou': 'Purchased by you',
  'detail.claimedByYou': 'Claimed by you',
  'detail.markGiven': 'Mark Given',
  'detail.release': 'Release',
  'detail.secretNoteLabel': 'Private Buyer Note (visible only to you)',
  'detail.secretNotePlaceholder': 'Store, promo code, hiding spot...',
  'detail.saveSecretNote': 'Save Secret Note',
  'detail.purchasedByPartner': 'Purchased by {name}.',
  'detail.claimedByPartner': 'Claimed by {name}.',
  'detail.deleteGift': 'Delete Gift',
  'detail.deleteTitle': 'Delete Gift?',
  'detail.deleteConfirm': 'Permanently delete "{title}" from the gift list?',
  'detail.confirmDelete': 'Confirm Delete',
  'detail.givenTitle': 'Mark as Given?',
  'detail.givenConfirm':
    'Move "{title}" to gifted history? Your private buyer note will never be shared.',
  'detail.reactionNoteLabel': 'Optional public reaction note',
  'detail.reactionNotePlaceholder': 'e.g. Loved it!',
  'detail.confirmGiven': 'Confirm Given',

  // ClaimedTab
  'claimed.sectionLabel': 'My secret shopping tracker',
  'claimed.totalBudget': 'Total budget',
  'claimed.loading': 'Loading your secret shopping list...',
  'claimed.emptyTitle': 'Nothing claimed yet',
  'claimed.emptyDesc':
    'Open any partner or shared gift in the Gallery to claim it or mark it purchased privately.',

  // SettingsDrawer
  'settings.title': 'Settings',
  'settings.languageLabel': 'Language',
  'settings.autoCaptureLabel': 'Group Auto-Capture',
  'settings.autoCaptureHint':
    'How the bot reacts when links, forwards, or #gift messages are posted',
  'settings.capturePrompt': 'Prompt',
  'settings.captureAuto': 'Auto-save',
  'settings.captureOff': 'Manual only',
  'settings.photoPromptLabel': 'Photo Capture Prompts',
  'settings.photoPromptHint': 'Prompt to save photos sent in the couple group',
  'settings.defaultCurrencyLabel': 'Default Currency',
  'settings.partnerLabelsLabel': 'Partner Display Labels',
  'settings.partnerLabelsHint': 'Optional custom nicknames shown on gift cards',
  'settings.timezoneLabel': 'Your Timezone',
  'settings.save': 'Save Settings',
  'settings.saveError': 'Failed to save settings',

  // Toasts & action errors
  'toast.giftSaved': 'Saved "{title}"',
  'toast.priorityUpdated': 'Priority set to {emoji} {label}',
  'toast.priorityError': 'Failed to update priority',
  'toast.giftUpdated': 'Gift updated',
  'toast.giftDeleted': 'Gift deleted',
  'toast.deleteError': 'Failed to delete gift',
  'toast.giftClaimed': 'Gift claimed secretly',
  'toast.giftPurchased': 'Marked as purchased',
  'toast.claimReleased': 'Claim released',
  'toast.claimError': 'Failed to update claim',
  'toast.secretNoteSaved': 'Secret note saved',
  'toast.secretNoteError': 'Failed to save secret note',
  'toast.giftGiven': 'Marked as given!',
  'toast.givenError': 'Failed to mark as given',
  'toast.settingsUpdated': 'Settings updated',
} as const;

export type TranslationKey = keyof typeof EN;

const RO: Record<TranslationKey, string> = {
  // App shell & navigation
  'app.title': 'Galerie cadouri',
  'app.addGift': '+ Adaugă',
  'app.settings': 'Setări',
  'app.loading': 'Se încarcă galeria de cadouri...',
  'app.authFallbackError': 'Nu s-a putut realiza autentificarea în Telegram Mini App.',
  'app.openInTelegram': 'Deschide în Telegram',
  'app.openInTelegramDesc': 'Această aplicație trebuie deschisă din botul Telegram Gift Bot.',
  'app.primaryTabs': 'File principale',
  'app.tabGallery': 'Galerie',
  'app.tabMyClaims': 'Rezervările mele ({count})',

  // Gallery
  'gallery.loading': 'Se încarcă cadourile...',
  'gallery.loadError': 'Nu s-au putut încărca cadourile',
  'gallery.claimedLoadError': 'Nu s-au putut încărca cadourile rezervate',
  'gallery.emptyTitle': 'Încă nu există cadouri aici',
  'gallery.emptyHint': 'Apasă {action} sau trimite un link ori o fotografie în grupul vostru.',

  // Common
  'common.close': 'Închide',
  'common.cancel': 'Anulează',
  'common.saving': 'Se salvează...',
  'common.deleting': 'Se șterge...',
  'common.error': 'Eroare',
  'common.all': 'Toate',
  'common.noPrice': 'Fără preț',
  'common.partner': 'Partener',
  'common.partnerNotJoined': 'Partener (neconectat încă)',
  'common.partnerPossessive': 'Partener',

  // Priorities
  'priority.1': 'Neapărat',
  'priority.2': 'Ridicată',
  'priority.3': 'Medie',
  'priority.4': 'Cândva',

  // Owner labels
  'owner.shared': 'Comun',
  'owner.mine': 'Al meu',
  'owner.partner': 'Partener',
  'owner.personal': 'Personal',

  // Sort options
  'sort.priority': 'Prioritate',
  'sort.priceAsc': 'Preț ↑',
  'sort.priceDesc': 'Preț ↓',
  'sort.newest': 'Cele mai noi',
  'sort.tooltip': 'Sortare: {label}',

  // FilterBar
  'filter.sectionLabel': 'Filtre și sortare',
  'filter.searchLabel': 'Caută cadouri',
  'filter.searchPlaceholder': 'Caută cadouri, notițe sau linkuri...',
  'filter.clearSearch': 'Șterge căutarea',
  'filter.ownerListLabel': 'Destinatar',
  'filter.ownerAll': 'Toate',
  'filter.ownerMine': 'Ale mele',
  'filter.ownerShared': 'Comune',
  'filter.priorityLabel': 'Filtru prioritate',

  // GiftCard & Gift badges
  'gift.bought': 'Cumpărat',
  'gift.claimed': 'Rezervat',
  'gift.purchased': 'Cumpărat',
  'gift.photosCount': '{count} fotografii',
  'gift.hiddenFrom': 'Ascuns de {name}',
  'gift.attachmentsCount': '{count} atașament',

  // Add / Edit Gift form
  'form.addGiftTitle': 'Adaugă cadou',
  'form.editGiftTitle': 'Editează cadoul',
  'form.titleLabel': 'Titlu *',
  'form.titleHintAdd': 'Care este cadoul? (până la 200 de caractere)',
  'form.titleHintEdit': 'Numele cadoului (până la 200 de caractere)',
  'form.titlePlaceholder': 'ex. Ibric ceramic pour-over',
  'form.titleError': 'Introdu un titlu pentru cadou (1–200 de caractere).',
  'form.forWho': 'Pentru cine?',
  'form.ownerLabel': 'Destinatar',
  'form.hideFrom': 'Ascunde de {name}',
  'form.hideFromHint': 'Doar tu vei vedea această idee de cadou ca să nu o uiți',
  'form.priorityLabel': 'Prioritate',
  'form.priceLabel': 'Preț',
  'form.priceHintAdd': 'Sumă opțională (ex. 450 sau 49.99)',
  'form.priceHintEdit': 'Lasă gol pentru a șterge prețul',
  'form.priceErrorAdd': 'Introdu un preț nenegativ (ex. 450 sau 49.99).',
  'form.priceErrorEdit': 'Introdu un preț nenegativ.',
  'form.currencyLabel': 'Monedă',
  'form.linkLabel': 'Link',
  'form.linkHint': 'Trebuie să înceapă cu https:// sau http://',
  'form.linkError': 'Introdu un URL valid care începe cu https:// sau http://.',
  'form.notesLabel': 'Notițe',
  'form.notesHintAdd': 'Culoare, mărime, magazin sau alte detalii',
  'form.notesHintEdit': 'Mărime, culoare, magazin sau alte detalii',
  'form.notesPlaceholder': 'Notițe opționale...',
  'form.saveGift': 'Salvează cadoul',
  'form.saveChanges': 'Salvează modificările',
  'form.saveGiftError': 'Nu s-a putut salva cadoul',
  'form.saveChangesError': 'Nu s-au putut salva modificările',

  // GiftDetailSheet
  'detail.edit': 'Editează',
  'detail.photosLabel': 'Fotografiile cadoului',
  'detail.photoAlt': '{title} ({current} din {total})',
  'detail.prevPhoto': 'Fotografia anterioară',
  'detail.nextPhoto': 'Fotografia următoare',
  'detail.viewPhoto': 'Vezi fotografia {index}',
  'detail.openLink': 'Deschide ↗',
  'detail.notes': 'Notițe',
  'detail.priority': 'Prioritate',
  'detail.yourWishlistTitle': 'Cadou din lista ta',
  'detail.yourWishlistDesc': 'Starea rezervării este ascunsă ca surprizele să rămână secrete.',
  'detail.secretShopTitle': 'Cumpărături secrete',
  'detail.sharedNotice':
    'Cadou comun: starea rezervării este vizibilă pentru ambii parteneri pentru a evita cumpărăturile duble.',
  'detail.markedAsGiven': 'Marcat ca oferit.',
  'detail.claim': 'Rezervă',
  'detail.markPurchased': 'Marchează cumpărat',
  'detail.purchasedByYou': 'Cumpărat de tine',
  'detail.claimedByYou': 'Rezervat de tine',
  'detail.markGiven': 'Marchează oferit',
  'detail.release': 'Eliberează',
  'detail.secretNoteLabel': 'Notiță privată (vizibilă doar pentru tine)',
  'detail.secretNotePlaceholder': 'Magazin, cod promo, ascunzătoare...',
  'detail.saveSecretNote': 'Salvează notița secretă',
  'detail.purchasedByPartner': 'Cumpărat de {name}.',
  'detail.claimedByPartner': 'Rezervat de {name}.',
  'detail.deleteGift': 'Șterge cadoul',
  'detail.deleteTitle': 'Ștergi cadoul?',
  'detail.deleteConfirm': 'Ștergi definitiv „{title}” din lista de cadouri?',
  'detail.confirmDelete': 'Confirmă ștergerea',
  'detail.givenTitle': 'Marchezi ca oferit?',
  'detail.givenConfirm':
    'Muți „{title}” în istoricul cadourilor oferite? Notița ta privată nu va fi distribuită niciodată.',
  'detail.reactionNoteLabel': 'Notiță publică opțională despre reacție',
  'detail.reactionNotePlaceholder': 'ex. I-a plăcut enorm!',
  'detail.confirmGiven': 'Confirmă oferirea',

  // ClaimedTab
  'claimed.sectionLabel': 'Lista mea de cumpărături secrete',
  'claimed.totalBudget': 'Buget total',
  'claimed.loading': 'Se încarcă lista ta secretă de cumpărături...',
  'claimed.emptyTitle': 'Nimic rezervat încă',
  'claimed.emptyDesc':
    'Deschide orice cadou al partenerului sau comun din Galerie pentru a-l rezerva sau marca drept cumpărat în secret.',

  // SettingsDrawer
  'settings.title': 'Setări',
  'settings.languageLabel': 'Limbă',
  'settings.autoCaptureLabel': 'Captare automată în grup',
  'settings.autoCaptureHint':
    'Cum reacționează botul când se trimit linkuri, mesaje redirecționate sau #gift',
  'settings.capturePrompt': 'Întreabă',
  'settings.captureAuto': 'Salvare auto',
  'settings.captureOff': 'Doar manual',
  'settings.photoPromptLabel': 'Întrebare la fotografii',
  'settings.photoPromptHint': 'Întreabă dacă vrei să salvezi fotografiile trimise în grup',
  'settings.defaultCurrencyLabel': 'Monedă implicită',
  'settings.partnerLabelsLabel': 'Porecle afișate',
  'settings.partnerLabelsHint': 'Porecle opționale afișate pe cardurile de cadouri',
  'settings.timezoneLabel': 'Fusul tău orar',
  'settings.save': 'Salvează setările',
  'settings.saveError': 'Nu s-au putut salva setările',

  // Toasts & action errors
  'toast.giftSaved': 'Salvat „{title}”',
  'toast.priorityUpdated': 'Prioritate setată la {emoji} {label}',
  'toast.priorityError': 'Nu s-a putut actualiza prioritatea',
  'toast.giftUpdated': 'Cadoul a fost actualizat',
  'toast.giftDeleted': 'Cadoul a fost șters',
  'toast.deleteError': 'Nu s-a putut șterge cadoul',
  'toast.giftClaimed': 'Cadou rezervat în secret',
  'toast.giftPurchased': 'Marcat ca cumpărat',
  'toast.claimReleased': 'Rezervarea a fost eliberată',
  'toast.claimError': 'Nu s-a putut actualiza rezervarea',
  'toast.secretNoteSaved': 'Notița secretă a fost salvată',
  'toast.secretNoteError': 'Nu s-a putut salva notița secretă',
  'toast.giftGiven': 'Marcat ca oferit!',
  'toast.givenError': 'Nu s-a putut marca ca oferit',
  'toast.settingsUpdated': 'Setările au fost actualizate',
};

const RU: Record<TranslationKey, string> = {
  // App shell & navigation
  'app.title': 'Галерея подарков',
  'app.addGift': '+ Добавить',
  'app.settings': 'Настройки',
  'app.loading': 'Загрузка галереи подарков...',
  'app.authFallbackError': 'Не удалось выполнить авторизацию в Telegram Mini App.',
  'app.openInTelegram': 'Откройте в Telegram',
  'app.openInTelegramDesc': 'Это приложение нужно открывать через вашего Telegram Gift Bot.',
  'app.primaryTabs': 'Основные вкладки',
  'app.tabGallery': 'Галерея',
  'app.tabMyClaims': 'Мои брони ({count})',

  // Gallery
  'gallery.loading': 'Загрузка подарков...',
  'gallery.loadError': 'Не удалось загрузить подарки',
  'gallery.claimedLoadError': 'Не удалось загрузить забронированные подарки',
  'gallery.emptyTitle': 'Пока здесь нет подарков',
  'gallery.emptyHint': 'Нажмите {action} или отправьте ссылку либо фото в ваш общий чат.',

  // Common
  'common.close': 'Закрыть',
  'common.cancel': 'Отмена',
  'common.saving': 'Сохранение...',
  'common.deleting': 'Удаление...',
  'common.error': 'Ошибка',
  'common.all': 'Все',
  'common.noPrice': 'Без цены',
  'common.partner': 'Партнёр',
  'common.partnerNotJoined': 'Партнёр (ещё не подключился)',
  'common.partnerPossessive': 'Партнёра',

  // Priorities
  'priority.1': 'Очень хочу',
  'priority.2': 'Высокий',
  'priority.3': 'Средний',
  'priority.4': 'Когда-нибудь',

  // Owner labels
  'owner.shared': 'Общий',
  'owner.mine': 'Моё',
  'owner.partner': 'Партнёр',
  'owner.personal': 'Личное',

  // Sort options
  'sort.priority': 'Приоритет',
  'sort.priceAsc': 'Цена ↑',
  'sort.priceDesc': 'Цена ↓',
  'sort.newest': 'Новые',
  'sort.tooltip': 'Сортировка: {label}',

  // FilterBar
  'filter.sectionLabel': 'Фильтры и сортировка',
  'filter.searchLabel': 'Поиск подарков',
  'filter.searchPlaceholder': 'Поиск подарков, заметок или ссылок...',
  'filter.clearSearch': 'Очистить поиск',
  'filter.ownerListLabel': 'Чей список',
  'filter.ownerAll': 'Все',
  'filter.ownerMine': 'Мои',
  'filter.ownerShared': 'Общие',
  'filter.priorityLabel': 'Фильтр по приоритету',

  // GiftCard & Gift badges
  'gift.bought': 'Куплено',
  'gift.claimed': 'Забронировано',
  'gift.purchased': 'Куплено',
  'gift.photosCount': 'Фото: {count}',
  'gift.hiddenFrom': 'Скрыто от {name}',
  'gift.attachmentsCount': 'Вложений: {count}',

  // Add / Edit Gift form
  'form.addGiftTitle': 'Добавить подарок',
  'form.editGiftTitle': 'Редактировать подарок',
  'form.titleLabel': 'Название *',
  'form.titleHintAdd': 'Что это за подарок? (до 200 символов)',
  'form.titleHintEdit': 'Обязательное название подарка (до 200 символов)',
  'form.titlePlaceholder': 'например, Керамический чайник пуровер',
  'form.titleError': 'Введите название подарка (1–200 символов).',
  'form.forWho': 'Для кого?',
  'form.ownerLabel': 'Владелец',
  'form.hideFrom': 'Скрыть от {name}',
  'form.hideFromHint': 'Эту идею подарка увидите только вы, чтобы не забыть её',
  'form.priorityLabel': 'Приоритет',
  'form.priceLabel': 'Цена',
  'form.priceHintAdd': 'Необязательно (например, 450 или 49.99)',
  'form.priceHintEdit': 'Оставьте пустым, чтобы убрать цену',
  'form.priceErrorAdd': 'Введите неотрицательную цену (например, 450 или 49.99).',
  'form.priceErrorEdit': 'Введите неотрицательную цену.',
  'form.currencyLabel': 'Валюта',
  'form.linkLabel': 'Ссылка',
  'form.linkHint': 'Должна начинаться с https:// или http://',
  'form.linkError': 'Введите корректный URL, начинающийся с https:// или http://.',
  'form.notesLabel': 'Заметки',
  'form.notesHintAdd': 'Цвет, размер, магазин или детали',
  'form.notesHintEdit': 'Размер, цвет, магазин или детали',
  'form.notesPlaceholder': 'Необязательные заметки...',
  'form.saveGift': 'Сохранить подарок',
  'form.saveChanges': 'Сохранить изменения',
  'form.saveGiftError': 'Не удалось сохранить подарок',
  'form.saveChangesError': 'Не удалось сохранить изменения',

  // GiftDetailSheet
  'detail.edit': 'Изменить',
  'detail.photosLabel': 'Фотографии подарка',
  'detail.photoAlt': '{title} ({current} из {total})',
  'detail.prevPhoto': 'Предыдущее фото',
  'detail.nextPhoto': 'Следующее фото',
  'detail.viewPhoto': 'Открыть фото {index}',
  'detail.openLink': 'Открыть ↗',
  'detail.notes': 'Заметки',
  'detail.priority': 'Приоритет',
  'detail.yourWishlistTitle': 'Подарок из вашего списка',
  'detail.yourWishlistDesc': 'Статус брони скрыт, чтобы сюрприз оставался в тайне.',
  'detail.secretShopTitle': 'Секретные покупки',
  'detail.sharedNotice':
    'Общий подарок: статус брони виден обоим партнёрам, чтобы избежать двойных покупок.',
  'detail.markedAsGiven': 'Отмечено как подаренное.',
  'detail.claim': 'Забронировать',
  'detail.markPurchased': 'Куплено',
  'detail.purchasedByYou': 'Куплено вами',
  'detail.claimedByYou': 'Забронировано вами',
  'detail.markGiven': 'Подарено',
  'detail.release': 'Снять бронь',
  'detail.secretNoteLabel': 'Личная заметка покупателя (видна только вам)',
  'detail.secretNotePlaceholder': 'Магазин, промокод, где спрятано...',
  'detail.saveSecretNote': 'Сохранить заметку',
  'detail.purchasedByPartner': 'Куплено: {name}.',
  'detail.claimedByPartner': 'Забронировано: {name}.',
  'detail.deleteGift': 'Удалить подарок',
  'detail.deleteTitle': 'Удалить подарок?',
  'detail.deleteConfirm': 'Удалить «{title}» из списка подарков навсегда?',
  'detail.confirmDelete': 'Удалить',
  'detail.givenTitle': 'Отметить как подаренное?',
  'detail.givenConfirm':
    'Перенести «{title}» в историю подарков? Ваша личная заметка никогда не будет показана.',
  'detail.reactionNoteLabel': 'Необязательная заметка о реакции',
  'detail.reactionNotePlaceholder': 'например, Очень понравилось!',
  'detail.confirmGiven': 'Подтвердить',

  // ClaimedTab
  'claimed.sectionLabel': 'Мой список секретных покупок',
  'claimed.totalBudget': 'Общий бюджет',
  'claimed.loading': 'Загрузка списка секретных покупок...',
  'claimed.emptyTitle': 'Пока ничего не забронировано',
  'claimed.emptyDesc':
    'Откройте любой подарок партнёра или общий подарок в Галерее, чтобы забронировать его или отметить купленным втайне.',

  // SettingsDrawer
  'settings.title': 'Настройки',
  'settings.languageLabel': 'Язык',
  'settings.autoCaptureLabel': 'Автозахват в группе',
  'settings.autoCaptureHint':
    'Как бот реагирует на ссылки, пересланные сообщения или тег #gift',
  'settings.capturePrompt': 'Спрашивать',
  'settings.captureAuto': 'Автосохранение',
  'settings.captureOff': 'Только вручную',
  'settings.photoPromptLabel': 'Запрос для фото',
  'settings.photoPromptHint': 'Предлагать сохранять фотографии из общего чата',
  'settings.defaultCurrencyLabel': 'Валюта по умолчанию',
  'settings.partnerLabelsLabel': 'Имена партнёров',
  'settings.partnerLabelsHint': 'Необязательные прозвища на карточках подарков',
  'settings.timezoneLabel': 'Часовой пояс',
  'settings.save': 'Сохранить настройки',
  'settings.saveError': 'Не удалось сохранить настройки',

  // Toasts & action errors
  'toast.giftSaved': 'Сохранено: «{title}»',
  'toast.priorityUpdated': 'Приоритет изменён: {emoji} {label}',
  'toast.priorityError': 'Не удалось обновить приоритет',
  'toast.giftUpdated': 'Подарок обновлён',
  'toast.giftDeleted': 'Подарок удалён',
  'toast.deleteError': 'Не удалось удалить подарок',
  'toast.giftClaimed': 'Подарок тайно забронирован',
  'toast.giftPurchased': 'Отмечено как купленное',
  'toast.claimReleased': 'Бронь снята',
  'toast.claimError': 'Не удалось обновить бронь',
  'toast.secretNoteSaved': 'Личная заметка сохранена',
  'toast.secretNoteError': 'Не удалось сохранить личную заметку',
  'toast.giftGiven': 'Отмечено как подаренное!',
  'toast.givenError': 'Не удалось отметить как подаренное',
  'toast.settingsUpdated': 'Настройки обновлены',
};

export const TRANSLATIONS: Record<AppLanguage, Record<TranslationKey, string>> = {
  en: EN,
  ro: RO,
  ru: RU,
};

export function t(
  lang: AppLanguage,
  key: TranslationKey,
  vars?: Record<string, string | number>,
): string {
  const dict = TRANSLATIONS[lang] ?? TRANSLATIONS.en;
  let text = dict[key];
  if (vars !== undefined) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}
