import { describe, expect, it } from 'vitest';
import {
  cartCount,
  cartReducer,
  cartSubtotalPaisa,
  EMPTY_CART,
  lineKey,
  toOrderRequest,
  type NewCartLine,
} from './cart';

const biryani: NewCartLine = {
  menuItemId: '11111111-1111-4111-8111-111111111111',
  nameEn: 'Kacchi Biryani',
  nameBn: 'কাচ্চি',
  unitPrice: '250.00',
  quantity: 1,
  spicyOptionId: null,
  spicyLabelEn: null,
  spicyLabelBn: null,
  addOnIds: [],
  addOnLabels: [],
  specialNote: null,
};

describe('cart', () => {
  it('merges identical lines and keeps differently-cooked ones apart', () => {
    let state = cartReducer(EMPTY_CART, { type: 'add', line: biryani });
    state = cartReducer(state, { type: 'add', line: { ...biryani, quantity: 2 } });
    expect(state.lines).toHaveLength(1);
    expect(state.lines[0]!.quantity).toBe(3);

    const spicier = { ...biryani, spicyOptionId: '22222222-2222-4222-8222-222222222222' };
    state = cartReducer(state, { type: 'add', line: spicier });
    expect(state.lines).toHaveLength(2);
    expect(lineKey(biryani)).not.toBe(lineKey(spicier));
  });

  it('counts add-ons into the subtotal and caps quantities', () => {
    let state = cartReducer(EMPTY_CART, {
      type: 'add',
      line: {
        ...biryani,
        addOnIds: ['33333333-3333-4333-8333-333333333333'],
        addOnLabels: [{ en: 'Extra borhani', bn: 'বোরহানি', price: '40.00' }],
      },
    });
    expect(cartSubtotalPaisa(state)).toBe(29_000);
    expect(cartCount(state)).toBe(1);

    state = cartReducer(state, { type: 'setQuantity', key: state.lines[0]!.key, quantity: 99 });
    expect(state.lines[0]!.quantity).toBe(20);
    state = cartReducer(state, { type: 'setQuantity', key: state.lines[0]!.key, quantity: 0 });
    expect(state.lines).toHaveLength(0);
  });

  it('builds the exact body the API accepts — nothing more', () => {
    const state = cartReducer(EMPTY_CART, {
      type: 'add',
      line: { ...biryani, quantity: 2, specialNote: 'no onion' },
    });
    expect(toOrderRequest(state)).toEqual({
      items: [{ menuItemId: biryani.menuItemId, quantity: 2, specialNote: 'no onion' }],
    });
  });
});
