import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeClaimedTotals,
  formatCurrencyTotalsMap,
  formatMajorInput,
  formatPrice,
  formatUrlHost,
  getPriorityMeta,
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
});
