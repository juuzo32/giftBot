import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SUPPORTED_LANGUAGES, t, TRANSLATIONS, type TranslationKey } from '../app/src/i18n.ts';
import {
  computeClaimedTotals,
  formatCurrencyTotalsMap,
  formatMajorInput,
  formatPrice,
  formatUrlHost,
  getPriorityMeta,
  getSortOptions,
  parseDeepLinkedGiftId,
  resolveOwnerLabel,
} from '../app/src/utils/format.ts';

describe('Mini App formatting & calculation helpers', () => {
  it('formats minor-unit prices and major input strings cleanly', () => {
    assert.equal(formatPrice(null, null, 'MDL'), 'No price');
    assert.equal(formatPrice(45000, 'MDL', 'MDL'), '450 MDL');
    assert.equal(formatPrice(125050, 'MDL', 'MDL'), '1 250.50 MDL');
    assert.equal(formatPrice(4999, null, 'EUR'), '49.99 EUR');

    assert.equal(formatMajorInput(null), '');
    assert.equal(formatMajorInput(45000), '450');
    assert.equal(formatMajorInput(4999), '49.99');
  });

  it('resolves priority metadata, owner labels with custom partner nicknames, and URL hosts', () => {
    assert.equal(getPriorityMeta(1).label, 'Must-Have');
    assert.equal(getPriorityMeta(1).emoji, '🔥');
    assert.equal(getPriorityMeta(4).emoji, '🧊');

    const users = [
      { user_id: 1, display_name: 'Alice' },
      { user_id: 2, display_name: 'Bob' },
    ];
    const labels = { '2': 'Bobby' };

    assert.equal(
      resolveOwnerLabel({ owner_type: 'shared', owner_user_id: null }, 1, users, labels),
      '💑 Shared',
    );
    assert.equal(
      resolveOwnerLabel({ owner_type: 'user', owner_user_id: 2 }, 1, users, labels),
      '👤 Bobby',
    );
    assert.equal(
      resolveOwnerLabel({ owner_type: 'user', owner_user_id: 1 }, 1, users, labels),
      '👤 Alice',
    );

    assert.equal(formatUrlHost('https://www.example.com/product/123'), 'example.com');
  });

  it('computes planned vs spent totals grouped by currency', () => {
    const totals = computeClaimedTotals(
      [
        {
          price_minor: 50000,
          currency: 'MDL',
          claim: {
            claimed_by_user_id: 1,
            state: 'claimed',
            secret_note: null,
            claimed_at: '',
            purchased_at: null,
          },
        },
        {
          price_minor: 100000,
          currency: 'MDL',
          claim: {
            claimed_by_user_id: 1,
            state: 'purchased',
            secret_note: null,
            claimed_at: '',
            purchased_at: '',
          },
        },
        {
          price_minor: 2500,
          currency: 'EUR',
          claim: {
            claimed_by_user_id: 1,
            state: 'purchased',
            secret_note: null,
            claimed_at: '',
            purchased_at: '',
          },
        },
      ],
      'MDL',
    );

    assert.deepEqual(totals.plannedByCurrency, { MDL: 50000 });
    assert.deepEqual(totals.spentByCurrency, { MDL: 100000, EUR: 2500 });
    assert.deepEqual(totals.combinedByCurrency, { MDL: 150000, EUR: 2500 });
    assert.equal(formatCurrencyTotalsMap(totals.plannedByCurrency), '500 MDL');
    assert.equal(formatCurrencyTotalsMap(totals.spentByCurrency), '1 000 MDL + 25 EUR');
    assert.equal(formatCurrencyTotalsMap(totals.combinedByCurrency), '1 500 MDL + 25 EUR');
  });

  it('parses deep-linked gift IDs from start_param, tgWebAppStartParam, and gift query param', () => {
    assert.equal(parseDeepLinkedGiftId('', 'gift_42'), 42);
    assert.equal(parseDeepLinkedGiftId('?tgWebAppStartParam=gift_99'), 99);
    assert.equal(parseDeepLinkedGiftId('?gift=7'), 7);

    // Invalid inputs
    assert.equal(parseDeepLinkedGiftId('', 'gift_0'), null);
    assert.equal(parseDeepLinkedGiftId('', 'gift_abc'), null);
    assert.equal(parseDeepLinkedGiftId('', 'other'), null);
    assert.equal(parseDeepLinkedGiftId('', '42'), null);
    assert.equal(parseDeepLinkedGiftId('', 'gift_99999999999999999999'), null);
    assert.equal(parseDeepLinkedGiftId('?tgWebAppStartParam=gift_0'), null);
    assert.equal(parseDeepLinkedGiftId('?gift=0'), null);
    assert.equal(parseDeepLinkedGiftId('?gift=abc'), null);
    assert.equal(parseDeepLinkedGiftId('?gift=gift_7'), null);
    assert.equal(parseDeepLinkedGiftId(''), null);

    // Precedence: startParam > tgWebAppStartParam > gift
    assert.equal(
      parseDeepLinkedGiftId('?tgWebAppStartParam=gift_99&gift=7', 'gift_42'),
      42,
    );
    assert.equal(
      parseDeepLinkedGiftId('?tgWebAppStartParam=gift_99&gift=7', null),
      99,
    );
    assert.equal(
      parseDeepLinkedGiftId('?tgWebAppStartParam=invalid&gift=7', 'other'),
      7,
    );
  });

  it('keeps identical non-empty translation keys across en, ro, and ru and interpolates variables', () => {
    assert.deepEqual(
      SUPPORTED_LANGUAGES.map((l) => l.value),
      ['en', 'ro', 'ru'],
    );

    const enKeys = Object.keys(TRANSLATIONS.en).sort() as TranslationKey[];
    const roKeys = Object.keys(TRANSLATIONS.ro).sort() as TranslationKey[];
    const ruKeys = Object.keys(TRANSLATIONS.ru).sort() as TranslationKey[];

    assert.deepEqual(roKeys, enKeys);
    assert.deepEqual(ruKeys, enKeys);
    assert.ok(enKeys.length > 0);

    for (const lang of ['en', 'ro', 'ru'] as const) {
      for (const key of enKeys) {
        const value = TRANSLATIONS[lang][key];
        assert.equal(typeof value, 'string', `${lang}.${key} should be a string`);
        assert.ok(value.trim().length > 0, `${lang}.${key} must not be empty`);
      }
    }

    assert.equal(t('ro', 'app.title'), 'Galerie cadouri');
    assert.equal(t('ru', 'app.title'), 'Галерея подарков');
    assert.equal(t('ro', 'app.tabMyClaims', { count: 3 }), 'Rezervările mele (3)');
    assert.equal(t('ru', 'app.tabMyClaims', { count: 3 }), 'Мои брони (3)');
    assert.equal(t('ro', 'form.hideFrom', { name: 'Ana' }), 'Ascunde de Ana');
    assert.equal(t('ru', 'form.hideFrom', { name: 'Анна' }), 'Скрыть от Анна');
    assert.equal(
      t('ro', 'toast.priorityUpdated', { emoji: '🔥', label: 'Neapărat' }),
      'Prioritate setată la 🔥 Neapărat',
    );
    assert.equal(
      t('ru', 'toast.priorityUpdated', { emoji: '🔥', label: 'Очень хочу' }),
      'Приоритет изменён: 🔥 Очень хочу',
    );
  });

  it('localizes format helpers for ro and ru', () => {
    assert.equal(formatPrice(null, null, 'MDL', 'ro'), 'Fără preț');
    assert.equal(formatPrice(null, null, 'MDL', 'ru'), 'Без цены');

    assert.equal(getPriorityMeta(1, 'ro').label, 'Neapărat');
    assert.equal(getPriorityMeta(1, 'ro').emoji, '🔥');
    assert.equal(getPriorityMeta(4, 'ru').label, 'Когда-нибудь');
    assert.equal(getPriorityMeta(4, 'ru').emoji, '🧊');

    assert.equal(
      resolveOwnerLabel({ owner_type: 'shared', owner_user_id: null }, 1, [], {}, 'ro'),
      '💑 Comun',
    );
    assert.equal(
      resolveOwnerLabel({ owner_type: 'shared', owner_user_id: null }, 1, [], {}, 'ru'),
      '💑 Общий',
    );
    assert.equal(
      resolveOwnerLabel({ owner_type: 'user', owner_user_id: 1 }, 1, [], {}, 'ro'),
      '👤 Al meu',
    );
    assert.equal(
      resolveOwnerLabel({ owner_type: 'user', owner_user_id: 2 }, 1, [], {}, 'ru'),
      '👤 Партнёр',
    );

    assert.equal(getSortOptions('ro')[0].label, 'Prioritate');
    assert.equal(getSortOptions('ru')[0].label, 'Приоритет');
  });
});
