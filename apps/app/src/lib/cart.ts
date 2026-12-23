/**
 * The cart: guards and their colors, before anything is ordered. Pure, tested in
 * cart.test.ts; cartStore.ts holds the live one. Lines keep ids only, so prices
 * and names always come from the current catalog. Which legs the guards are made
 * for is chosen once for the whole cart.
 */

import type { OrderStatus } from '@forms/shared';
import { MAX_CHECKOUT_ITEMS } from '@forms/shared/checkout';
import {
  orderColors,
  resolvePicks,
  type ColorPart,
  type ColorPicks,
  type OrderColor,
} from '@forms/shared/colors';

import { sessionLegs, sessionStatus, type ScanSession } from './library';

export interface CartItem {
  productId: string;
  /** One color per part, as the customer saw them when adding. */
  colors: ColorPicks;
  quantity: number;
}

export interface CartLine extends CartItem {
  id: string;
}

export interface Cart {
  lines: CartLine[];
  /** Scan session the guards are made for; null means the newest. */
  scanKey: string | null;
  /** The payment last opened and what it was for, until the server settles it. */
  paying: { orderId: string; items: CartItem[] } | null;
}

export const EMPTY_CART: Cart = { lines: [], scanKey: null, paying: null };

type CartProduct = { id: string; purchasable: boolean; colorOptions: readonly ColorPart[] };

export function cartCount(cart: Pick<Cart, 'lines'>): number {
  return cart.lines.reduce((sum, line) => sum + line.quantity, 0);
}

function sameGuard(a: CartItem, b: CartItem): boolean {
  const parts = Object.keys(a.colors);
  return (
    a.productId === b.productId &&
    parts.length === Object.keys(b.colors).length &&
    parts.every((part) => a.colors[part] === b.colors[part])
  );
}

function nextId(lines: readonly CartLine[]): string {
  return String(lines.reduce((max, line) => Math.max(max, Number(line.id)), 0) + 1);
}

/** One more of this guard in these colors. A full cart stays as it is. */
export function addToCart(cart: Cart, productId: string, colors: ColorPicks): Cart {
  if (cartCount(cart) >= MAX_CHECKOUT_ITEMS) {
    return cart;
  }
  const item = { productId, colors, quantity: 1 };
  const same = cart.lines.find((line) => sameGuard(line, item));
  return same
    ? setQuantity(cart, same.id, same.quantity + 1)
    : { ...cart, lines: [...cart.lines, { ...item, id: nextId(cart.lines) }] };
}

/** Held between 1 and what is left of the cart's limit. */
export function setQuantity(cart: Cart, id: string, quantity: number): Cart {
  const others = cartCount({ lines: cart.lines.filter((line) => line.id !== id) });
  const held = Math.max(1, Math.min(quantity, MAX_CHECKOUT_ITEMS - others));
  return {
    ...cart,
    lines: cart.lines.map((line) => (line.id === id ? { ...line, quantity: held } : line)),
  };
}

export function setColors(cart: Cart, id: string, colors: ColorPicks): Cart {
  return {
    ...cart,
    lines: cart.lines.map((line) => (line.id === id ? { ...line, colors } : line)),
  };
}

/** Lines that became the same guard in the same colors turn into one. */
export function mergeLines(cart: Cart): Cart {
  const lines: CartLine[] = [];
  for (const line of cart.lines) {
    const at = lines.findIndex((other) => sameGuard(other, line));
    if (at === -1) {
      lines.push(line);
    } else {
      lines[at] = { ...lines[at]!, quantity: lines[at]!.quantity + line.quantity };
    }
  }
  return { ...cart, lines };
}

export function removeLine(cart: Cart, id: string): Cart {
  return { ...cart, lines: cart.lines.filter((line) => line.id !== id) };
}

/** Undo of removeLine. */
export function restoreLine(cart: Cart, line: CartLine, at: number): Cart {
  if (cartCount(cart) + line.quantity > MAX_CHECKOUT_ITEMS) {
    return cart;
  }
  const lines = [...cart.lines];
  lines.splice(at, 0, { ...line, id: nextId(lines) });
  return mergeLines({ ...cart, lines });
}

/** Takes out what was paid for. Anything added since stays. */
export function settlePaid(cart: Cart): Cart {
  const lines = cart.lines.flatMap((line) => {
    const paid = cart.paying?.items.find((item) => sameGuard(item, line))?.quantity ?? 0;
    return line.quantity > paid ? [{ ...line, quantity: line.quantity - paid }] : [];
  });
  return { ...cart, lines, paying: null };
}

function isItem(value: unknown): value is CartItem {
  const item = value as CartItem | null;
  return (
    typeof item === 'object' &&
    item !== null &&
    typeof item.productId === 'string' &&
    Number.isInteger(item.quantity) &&
    item.quantity > 0 &&
    typeof item.colors === 'object' &&
    item.colors !== null &&
    Object.values(item.colors).every((color) => typeof color === 'string')
  );
}

/** A stored cart. Anything unreadable is an empty cart, never a crash. */
export function parseCart(raw: string | null): Cart {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? 'null');
  } catch {
    return EMPTY_CART;
  }
  if (typeof value !== 'object' || value === null) {
    return EMPTY_CART;
  }
  const { lines, scanKey, paying } = value as Partial<Cart>;
  const items = Array.isArray(lines) ? lines.filter(isItem) : [];
  if (cartCount({ lines: items as CartLine[] }) > MAX_CHECKOUT_ITEMS) {
    return EMPTY_CART;
  }
  return {
    lines: items.map(({ productId, colors, quantity }, i) => ({
      id: String(i + 1),
      productId,
      colors,
      quantity,
    })),
    scanKey: typeof scanKey === 'string' ? scanKey : null,
    paying:
      typeof paying?.orderId === 'string' && Array.isArray(paying.items)
        ? { orderId: paying.orderId, items: paying.items.filter(isItem) }
        : null,
  };
}

export type LineProblem = 'gone' | 'color' | null;

/** What stops a line from being bought. A withdrawn color is never swapped
 * silently: the customer picks another. */
export function lineProblem(line: CartItem, product: CartProduct | undefined): LineProblem {
  if (!product?.purchasable) {
    return 'gone';
  }
  return orderColors(product.colorOptions, line.colors) ? null : 'color';
}

/** The cart with an earlier order's guard added in its colors, or null when it cannot be
 * bought again. A color no longer offered stays, so the cart asks for another. */
export function orderAgain(
  cart: Cart,
  order: { productId: string | null; status: OrderStatus; colors: readonly OrderColor[] },
  products: readonly CartProduct[],
): Cart | null {
  const placed = order.status !== 'pending_payment' && order.status !== 'cancelled';
  const product = products.find((candidate) => candidate.id === order.productId);
  if (!placed || !product?.purchasable) return null;
  const picks = Object.fromEntries(order.colors.map(({ part, color }) => [part, color]));
  return addToCart(cart, product.id, picks);
}

/** The chosen colors that are still offered, for display. */
export function lineColors(line: CartItem, product: CartProduct): OrderColor[] {
  return product.colorOptions.flatMap((part) => {
    const id = line.colors[part.id];
    return id === undefined ? [] : (orderColors([part], { [part.id]: id }) ?? []);
  });
}

/** Picks one color; parts whose color is gone get the one the picker shows. */
export function recolor(
  line: CartItem,
  parts: readonly ColorPart[],
  part: string,
  color: string,
): ColorPicks {
  return resolvePicks(parts, { ...line.colors, [part]: color });
}

/** Scans the cart can be made for, newest first: any with a measured leg. */
export function cartScans(sessions: readonly ScanSession[]): ScanSession[] {
  return sessions
    .filter((session) => sessionLegs(session).some((scan) => scan.status === 'ready'))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The chosen scan while it can still be used, else the newest whose legs are all
 * done: a leg still being measured would leave a guard out of the order. */
export function cartScan(
  sessions: readonly ScanSession[],
  chosen: string | null,
): ScanSession | null {
  const options = cartScans(sessions);
  return (
    options.find((session) => session.key === chosen) ??
    options.find((session) => sessionStatus(session) !== 'processing') ??
    options[0] ??
    null
  );
}

/** The one thing the cart's button does, first match first. */
export type CartStep =
  'loading' | 'checking' | 'unavailable' | 'measuring' | 'scan' | 'account' | 'pay';

export function cartStep(state: {
  loading: boolean;
  checking: boolean;
  problems: boolean;
  legs: number;
  measuring: boolean;
  member: boolean;
}): CartStep {
  if (state.checking) return 'checking';
  if (state.problems) return 'unavailable';
  if (state.legs === 0) {
    return state.loading ? 'loading' : state.measuring ? 'measuring' : 'scan';
  }
  return state.member ? 'pay' : 'account';
}
