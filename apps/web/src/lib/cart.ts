'use client';

import { toPaisa } from './money';

/**
 * The cart, as a pure reducer.
 *
 * Keeping it pure (no React, no storage, no network) is what makes the ordering
 * rules testable: two taps on the same dish merge into one line with quantity 2,
 * a different spice level or add-on set stays a separate line because the kitchen
 * has to cook it differently, and the subtotal is an integer-paisa sum.
 *
 * The cart is persisted per table in `sessionStorage`, so a reload on the way back
 * from the washroom does not lose the order, and closed tabs take the cart with
 * them (a stale cart from yesterday's visit must never be sent).
 */
export interface CartLine {
  readonly key: string;
  readonly menuItemId: string;
  readonly nameEn: string;
  readonly nameBn: string | null;
  readonly unitPrice: string;
  readonly quantity: number;
  readonly spicyOptionId: string | null;
  readonly spicyLabelEn: string | null;
  readonly spicyLabelBn: string | null;
  readonly addOnIds: readonly string[];
  readonly addOnLabels: readonly { en: string; bn: string | null; price: string }[];
  readonly specialNote: string | null;
}

export interface CartState {
  readonly lines: readonly CartLine[];
  readonly notes: string;
}

export const EMPTY_CART: CartState = { lines: [], notes: '' };

/** What a dish dialog hands to the reducer: a line without its derived key. */
export type NewCartLine = Omit<CartLine, 'key'>;

export type CartAction =
  | { type: 'add'; line: Omit<CartLine, 'key'> }
  | { type: 'remove'; key: string }
  | { type: 'setQuantity'; key: string; quantity: number }
  | { type: 'note'; text: string }
  | { type: 'clear' }
  | { type: 'replace'; state: CartState };

/** Stable identity for "the same dish, cooked the same way". */
export function lineKey(line: Omit<CartLine, 'key'>): string {
  const addOns = [...line.addOnIds].sort().join(',');
  return [line.menuItemId, line.spicyOptionId ?? '-', addOns || '-', line.specialNote ?? '-'].join(
    '|',
  );
}

export function cartReducer(state: CartState, action: CartAction): CartState {
  switch (action.type) {
    case 'add': {
      const key = lineKey(action.line);
      const existing = state.lines.find((line) => line.key === key);
      if (existing) {
        return {
          ...state,
          lines: state.lines.map((line) =>
            line.key === key
              ? { ...line, quantity: Math.min(20, line.quantity + action.line.quantity) }
              : line,
          ),
        };
      }
      return {
        ...state,
        lines: [
          ...state.lines,
          { ...action.line, key, quantity: Math.min(20, action.line.quantity) },
        ],
      };
    }
    case 'remove':
      return { ...state, lines: state.lines.filter((line) => line.key !== action.key) };
    case 'setQuantity': {
      const quantity = Math.max(0, Math.min(20, Math.trunc(action.quantity)));
      if (quantity === 0)
        return { ...state, lines: state.lines.filter((line) => line.key !== action.key) };
      return {
        ...state,
        lines: state.lines.map((line) => (line.key === action.key ? { ...line, quantity } : line)),
      };
    }
    case 'note':
      return { ...state, notes: action.text.slice(0, 300) };
    case 'clear':
      return EMPTY_CART;
    case 'replace':
      return action.state;
    default:
      return state;
  }
}

/** Subtotal in paisa: unit price × quantity, plus add-ons, per line. */
export function cartSubtotalPaisa(state: CartState): number {
  return state.lines.reduce((total, line) => {
    const addOns = line.addOnLabels.reduce((sum, addOn) => sum + toPaisa(addOn.price), 0);
    return total + (toPaisa(line.unitPrice) + addOns) * Math.max(1, line.quantity);
  }, 0);
}

export function cartCount(state: CartState): number {
  return state.lines.reduce((total, line) => total + line.quantity, 0);
}

/** The exact body `POST /orders` accepts. Nothing else is ever sent. */
export function toOrderRequest(state: CartState): {
  items: {
    menuItemId: string;
    quantity: number;
    spicyOptionId?: string;
    addOnIds?: string[];
    specialNote?: string;
  }[];
  notes?: string;
} {
  return {
    items: state.lines.map((line) => ({
      menuItemId: line.menuItemId,
      quantity: line.quantity,
      ...(line.spicyOptionId ? { spicyOptionId: line.spicyOptionId } : {}),
      ...(line.addOnIds.length > 0 ? { addOnIds: [...line.addOnIds] } : {}),
      ...(line.specialNote ? { specialNote: line.specialNote } : {}),
    })),
    ...(state.notes.trim().length > 0 ? { notes: state.notes.trim() } : {}),
  };
}

const storageKey = (tableToken: string): string => `qrdining.cart.${tableToken}`;

export function loadCart(tableToken: string): CartState {
  try {
    const raw = sessionStorage.getItem(storageKey(tableToken));
    if (!raw) return EMPTY_CART;
    const parsed: unknown = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !Array.isArray((parsed as CartState).lines) ||
      typeof (parsed as CartState).notes !== 'string'
    ) {
      return EMPTY_CART;
    }
    return parsed as CartState;
  } catch {
    return EMPTY_CART;
  }
}

export function saveCart(tableToken: string, state: CartState): void {
  try {
    if (state.lines.length === 0 && state.notes.length === 0) {
      sessionStorage.removeItem(storageKey(tableToken));
      return;
    }
    sessionStorage.setItem(storageKey(tableToken), JSON.stringify(state));
  } catch {
    // Storage full or blocked: the in-memory cart still works for this page.
  }
}
