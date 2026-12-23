import { MAX_CHECKOUT_ITEMS } from '@forms/shared/checkout';
import { describe, expect, it, vi } from 'vitest';

import type { Order } from './api';
import {
  EMPTY_CART,
  addToCart,
  cartCount,
  cartScan,
  cartStep,
  lineColors,
  lineProblem,
  mergeLines,
  orderAgain,
  parseCart,
  recolor,
  removeLine,
  restoreLine,
  setColors,
  setQuantity,
  settlePaid,
  type Cart,
} from './cart';
import { createCartStore } from './cartStore';
import { groupScanSessions, type Scan } from './library';
import { settleCart } from './settleCart';

const RED = { body: 'red' };
const BLUE = { body: 'blue' };
const cartOf = (...items: [string, Record<string, string>, number][]): Cart =>
  parseCart(
    JSON.stringify({
      lines: items.map(([productId, colors, quantity]) => ({ productId, colors, quantity })),
    }),
  );
const shape = (cart: Cart) => cart.lines.map((l) => [l.productId, l.colors, l.quantity]);

describe('cart lines', () => {
  it('adds the same guard in the same colors to its line, and anything else as a new one', () => {
    let cart = addToCart(EMPTY_CART, 'a', { x: '1', y: '2' });
    cart = addToCart(cart, 'a', { y: '2', x: '1' });
    cart = addToCart(cart, 'a', { x: '1', y: '3' });
    cart = addToCart(cart, 'b', {});
    expect(cart.lines.map((l) => l.quantity)).toEqual([2, 1, 1]);
    expect(new Set(cart.lines.map((l) => l.id)).size).toBe(3);
    expect(cartCount(cart)).toBe(4);
  });

  it('never holds more than one payment takes', () => {
    const cart = cartOf(['a', RED, 4], ['b', {}, 1]);
    expect(setQuantity(cart, '2', 9).lines[1]!.quantity).toBe(MAX_CHECKOUT_ITEMS - 4);
    expect(setQuantity(cart, '1', 0).lines[0]!.quantity).toBe(1);
    const full = setQuantity(cart, '2', 2);
    expect(addToCart(full, 'c', {})).toBe(full);
  });

  it('merges lines that became the same after a color change', () => {
    const cart = setColors(cartOf(['a', RED, 1], ['a', BLUE, 2]), '2', RED);
    expect(shape(mergeLines(cart))).toEqual([['a', RED, 3]]);
  });

  it('puts a removed line back where it was, unless there is no room left', () => {
    const cart = cartOf(['a', RED, 2], ['b', {}, 1]);
    const without = removeLine(cart, '1');
    expect(shape(without)).toEqual([['b', {}, 1]]);
    expect(shape(restoreLine(without, cart.lines[0]!, 0))).toEqual(shape(cart));
    const full = setQuantity(without, '2', MAX_CHECKOUT_ITEMS);
    expect(restoreLine(full, cart.lines[0]!, 0)).toBe(full);
  });
});

describe('parseCart', () => {
  it('reads back what was stored', () => {
    const cart: Cart = {
      ...cartOf(['a', RED, 2]),
      scanKey: 's',
      paying: { orderId: 'o', items: [{ productId: 'a', colors: RED, quantity: 2 }] },
    };
    expect(parseCart(JSON.stringify(cart))).toEqual(cart);
  });

  it.each([null, '', '{', '[]', '7', '{"lines":7}', '{"lines":[null,{"productId":1}]}'])(
    'reads %s as an empty cart',
    (raw) => {
      expect(parseCart(raw)).toEqual(EMPTY_CART);
    },
  );
});

describe('what can still be bought', () => {
  const color = (id: string) => ({ id, name: id.toUpperCase(), hex: '#111111' });
  const product = {
    id: 'a',
    purchasable: true,
    colorOptions: [
      { id: 'body', name: 'Body', colors: [color('red'), color('blue')] },
      { id: 'liner', name: 'Liner', colors: [color('grey')] },
    ],
  };
  const line = { productId: 'a', colors: { body: 'red', liner: 'grey' }, quantity: 1 };

  it('flags a guard or a color that is no longer sold', () => {
    expect(lineProblem(line, product)).toBeNull();
    expect(lineProblem(line, undefined)).toBe('gone');
    expect(lineProblem(line, { ...product, purchasable: false })).toBe('gone');
    expect(lineProblem({ ...line, colors: { body: 'gold', liner: 'grey' } }, product)).toBe(
      'color',
    );
    expect(lineProblem({ ...line, colors: { body: 'red' } }, product)).toBe('color');
  });

  it('shows only colors that still exist, and picking one makes the line whole', () => {
    const stale = { ...line, colors: { body: 'gold', liner: 'pink' } };
    expect(lineColors(stale, product)).toEqual([]);
    expect(lineColors(line, product).map((c) => c.color_name)).toEqual(['RED', 'GREY']);
    const colors = recolor(stale, product.colorOptions, 'body', 'blue');
    expect(colors).toEqual({ body: 'blue', liner: 'grey' });
    expect(lineProblem({ ...line, colors }, product)).toBeNull();
  });
});

describe('cartScan', () => {
  const scan = (id: string, leg: Scan['leg'], pairId: string, day: number, status = 'ready') =>
    ({
      id,
      leg,
      pairId,
      status,
      createdAt: `2026-12-${day}T00:00:00Z`,
      failedStep: null,
    }) as Scan;
  const sessions = groupScanSessions([
    scan('1', 'L', 'old', 10),
    scan('2', 'R', 'old', 10),
    scan('3', 'L', 'half', 20),
    scan('4', 'R', 'half', 20, 'processing'),
    scan('5', 'L', 'new', 21, 'processing'),
  ]);

  it('uses the chosen scan, else the newest that is finished', () => {
    expect(cartScan(sessions, 'half')?.key).toBe('half');
    expect(cartScan(sessions, null)?.key).toBe('old');
    expect(cartScan(sessions, 'deleted')?.key).toBe('old');
  });

  it('falls back to a half finished one, and to none', () => {
    expect(
      cartScan(
        sessions.filter((s) => s.key !== 'old'),
        null,
      )?.key,
    ).toBe('half');
    expect(
      cartScan(
        sessions.filter((s) => s.key === 'new'),
        null,
      ),
    ).toBeNull();
  });
});

describe('cartStep', () => {
  const ready = {
    loading: false,
    checking: false,
    problems: false,
    legs: 2,
    measuring: false,
    member: true,
  };
  it.each([
    ['pay', {}],
    ['account', { member: false }],
    ['scan', { legs: 0, member: false }],
    ['measuring', { legs: 0, measuring: true }],
    ['loading', { legs: 0, loading: true }],
    // Reloading what is already known must not take the button away.
    ['pay', { loading: true }],
    ['unavailable', { problems: true, legs: 0 }],
    ['checking', { checking: true, problems: true }],
  ])('%s', (step, patch) => {
    expect(cartStep({ ...ready, ...patch })).toBe(step);
  });
});

function memory(initial: string | null = null) {
  let value = initial;
  return {
    getItem: vi.fn(async () => value),
    setItem: vi.fn(async (_key: string, next: string) => {
      value = next;
    }),
    removeItem: vi.fn(async () => {
      value = null;
    }),
    read: () => parseCart(value),
  };
}

describe('cart store', () => {
  it('survives a restart', async () => {
    const storage = memory();
    const store = createCartStore(storage);
    await store.ready;
    await store.update((cart) => addToCart(cart, 'a', RED));
    const next = createCartStore(storage);
    expect(next.get().loaded).toBe(false);
    await next.ready;
    expect(shape(next.get().cart)).toEqual([['a', RED, 1]]);
  });

  it('keeps a guard added before the stored cart was read', async () => {
    const storage = memory(JSON.stringify(cartOf(['a', RED, 1])));
    const store = createCartStore(storage);
    await store.update((cart) => addToCart(cart, 'b', {}));
    expect(shape(store.get().cart)).toEqual([
      ['a', RED, 1],
      ['b', {}, 1],
    ]);
    expect(shape(storage.read())).toHaveLength(2);
  });

  it('works without storage, or with one that fails', async () => {
    const broken = {
      getItem: async () => Promise.reject(new Error('locked')),
      setItem: async () => Promise.reject(new Error('full')),
      removeItem: async () => undefined,
    };
    for (const storage of [undefined, broken]) {
      const store = createCartStore(storage);
      await store.update((cart) => addToCart(cart, 'a', {}));
      expect(cartCount(store.get().cart)).toBe(1);
    }
  });
});

describe('settleCart', () => {
  const paid = { productId: 'a', colors: RED, quantity: 1 };
  async function setup(paying: Cart['paying'] = { orderId: 'o1', items: [paid] }) {
    const store = createCartStore(
      memory(JSON.stringify({ ...cartOf(['a', RED, 2], ['b', {}, 1]), paying })),
    );
    await store.ready;
    return store;
  }
  const order = (status: string) => ({ id: 'o1', status }) as Order;
  const noWait = async () => {};

  it('takes out only what was paid for', async () => {
    const store = await setup();
    expect(await settleCart(store, async () => [order('paid')], noWait)).toBe(true);
    expect(shape(store.get().cart)).toEqual([
      ['a', RED, 1],
      ['b', {}, 1],
    ]);
    expect(store.get()).toMatchObject({ checking: false, cart: { paying: null } });
  });

  it('waits for a payment the server has not heard of yet', async () => {
    const store = await setup();
    const answers = [order('pending_payment'), order('paid')];
    const list = vi.fn(async () => [answers.shift()!]);
    expect(await settleCart(store, list, noWait)).toBe(true);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('keeps the cart, and keeps asking next time, while it is unpaid or offline', async () => {
    for (const list of [
      async () => [order('pending_payment')],
      async () => Promise.reject(new Error('offline')),
    ]) {
      const store = await setup();
      expect(await settleCart(store, list, noWait)).toBe(false);
      expect(cartCount(store.get().cart)).toBe(3);
      expect(store.get().cart.paying?.orderId).toBe('o1');
      expect(store.get().checking).toBe(false);
    }
  });

  it('keeps the cart when the payment was cancelled or is not theirs', async () => {
    for (const orders of [[order('cancelled')], []]) {
      const store = await setup();
      expect(await settleCart(store, async () => orders, noWait)).toBe(false);
      expect(cartCount(store.get().cart)).toBe(3);
      expect(store.get().cart.paying).toBeNull();
    }
  });

  it('asks nothing when no payment was opened', async () => {
    const list = vi.fn(async () => []);
    expect(await settleCart(await setup(null), list, noWait)).toBe(false);
    expect(list).not.toHaveBeenCalled();
  });

  it('settlePaid clears a cart that was paid for whole', () => {
    const cart = cartOf(['a', RED, 1]);
    expect(settlePaid({ ...cart, paying: { orderId: 'o', items: [paid] } }).lines).toEqual([]);
  });
});

describe('orderAgain', () => {
  const products = [
    { id: 'a', purchasable: true, colorOptions: [] },
    { id: 'soon', purchasable: false, colorOptions: [] },
  ];
  const red = { part: 'body', part_name: 'Body', color: 'red', color_name: 'Red', hex: '#B0362C' };
  const order = { productId: 'a', status: 'delivered', colors: [red] } as const;

  it('adds the same guard in the same colors', () => {
    expect(shape(orderAgain(EMPTY_CART, order, products)!)).toEqual([['a', RED, 1]]);
  });

  it('is not offered for a guard off sale, or an order that was never made', () => {
    expect(orderAgain(EMPTY_CART, { ...order, productId: 'soon' }, products)).toBeNull();
    expect(orderAgain(EMPTY_CART, { ...order, productId: null }, products)).toBeNull();
    expect(orderAgain(EMPTY_CART, { ...order, status: 'cancelled' }, products)).toBeNull();
    expect(orderAgain(EMPTY_CART, { ...order, status: 'pending_payment' }, products)).toBeNull();
  });
});
