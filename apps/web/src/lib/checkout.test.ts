import { MAX_CHECKOUT_ITEMS } from '@forms/shared/checkout';
import { afterEach, describe, expect, it } from 'vitest';

import {
  MAX_CHECKOUT_BODY_BYTES,
  PENDING_CHECKOUT_CAP,
  SESSION_TTL_SECONDS,
  bearerToken,
  buildSessionParams,
  corsHeaders,
  handleCheckout,
  parseCheckoutBody,
  preflightHeaders,
  priceOrder,
  readCappedText,
  supabaseCheckoutStore,
  type CheckoutConfig,
  type CheckoutDeps,
  type CheckoutProduct,
  type CheckoutScan,
  type CheckoutStore,
  type CheckoutStripe,
  type NewOrder,
} from './checkout';
import {
  CHECKOUT_GATES_OFF,
  EnvConfigError,
  getCheckoutAllowedOrigins,
  getSiteUrl,
  getStripeShippingCountries,
  type CheckoutGates,
} from './env';

const USER = '00000000-0000-4000-8000-0000000000d1';
const OTHER = '00000000-0000-4000-8000-0000000000d2';
const PRODUCT = '00000000-0000-4000-8000-0000000000c1';
const LEFT = '00000000-0000-4000-8000-0000000000b1';
const RIGHT = '00000000-0000-4000-8000-0000000000b2';
const ORDER = '00000000-0000-4000-8000-0000000000a1';
const ORDER2 = '00000000-0000-4000-8000-0000000000a2';
const ORDER3 = '00000000-0000-4000-8000-0000000000a3';
const PRODUCT2 = '00000000-0000-4000-8000-0000000000c2';
const NOW = new Date('2026-09-30T12:00:00Z');

function scan(id: string, leg: string, patch: Partial<CheckoutScan> = {}): CheckoutScan {
  return { id, user_id: USER, leg, status: 'ready', deleted_at: null, ...patch };
}

function setup(
  opts: {
    product?: Partial<CheckoutProduct> | null;
    /** Other products, by id. */
    catalog?: Record<string, Partial<CheckoutProduct>>;
    scans?: CheckoutScan[];
    validated?: string[];
    pending?: number;
    stripeFails?: boolean;
    sessionWriteFails?: boolean;
    deleting?: boolean;
    user?: { id: string; email: string | null; is_anonymous: boolean } | null;
  } = {},
) {
  const log = {
    inserted: [] as NewOrder[],
    sessionWrites: [] as [string, string][],
    deleted: [] as string[],
    pendingQuery: [] as [string, string][],
    stripeCalls: [] as { params: unknown; options: { idempotencyKey: string } }[],
  };
  const store: CheckoutStore = {
    async hasDeletionRequest() {
      return opts.deleting ?? false;
    },
    async getProduct(id) {
      if (opts.catalog?.[id]) {
        return { ...SESSION_PRODUCT, id, ...opts.catalog[id] };
      }
      if (opts.product === null || id !== PRODUCT) {
        return null;
      }
      return {
        id: PRODUCT,
        name: 'Custom Shin Guard',
        base_price_cents: 8900,
        currency: 'usd',
        active: true,
        availability: 'available',
        sizing_modes: ['custom'],
        color_options: [],
        ...opts.product,
      };
    },
    async getScans(ids) {
      return (opts.scans ?? [scan(LEFT, 'L'), scan(RIGHT, 'R')]).filter((s) => ids.includes(s.id));
    },
    async validatedScanIds(ids) {
      return (opts.validated ?? [LEFT, RIGHT]).filter((id) => ids.includes(id));
    },
    async countPendingSince(userId, since) {
      log.pendingQuery.push([userId, since]);
      return opts.pending ?? 0;
    },
    async insertOrders(orders) {
      log.inserted.push(...orders);
    },
    async setCheckoutSession(orderIds, sessionId) {
      if (opts.sessionWriteFails) {
        throw new Error('db down');
      }
      log.sessionWrites.push(...orderIds.map((id): [string, string] => [id, sessionId]));
    },
    async deleteOrders(orderIds) {
      log.deleted.push(...orderIds);
    },
  };
  const stripe: CheckoutStripe = {
    checkout: {
      sessions: {
        async create(params, options) {
          log.stripeCalls.push({ params, options });
          if (opts.stripeFails) {
            throw new Error('card network on fire');
          }
          return { id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' };
        },
      },
    },
  };
  const user =
    opts.user === undefined
      ? { id: USER, email: 'kid@example.com', is_anonymous: false }
      : opts.user;

  const newIds = [ORDER, ORDER2, ORDER3];
  const deps = (patch: Partial<CheckoutDeps> = {}): CheckoutDeps => ({
    authorization: 'Bearer good-token',
    rawBody: JSON.stringify({ product_id: PRODUCT, scan_id_left: LEFT, scan_id_right: RIGHT }),
    config: { configured: true, siteUrl: 'https://zells.com', shippingCountries: ['US', 'CA'] },
    verifyToken: async (token) => (token === 'good-token' ? user : null),
    getStore: () => store,
    getStripe: () => stripe,
    now: () => NOW,
    newId: () => newIds.shift()!,
    ...patch,
  });
  return { deps, log };
}

describe('priceOrder', () => {
  it('charges the base price per leg', () => {
    expect(priceOrder({ base_price_cents: 8900 }, 1)).toEqual({
      unit_amount_cents: 8900,
      quantity: 1,
      amount_cents: 8900,
    });
    expect(priceOrder({ base_price_cents: 8900 }, 2).amount_cents).toBe(17800);
  });
});

describe('parseCheckoutBody', () => {
  const ok = { product_id: PRODUCT, scan_id_left: LEFT, scan_id_right: null };

  it('accepts one or two distinct scans', () => {
    expect(parseCheckoutBody(JSON.stringify(ok))).toEqual([{ ...ok, colors: {}, placement: null }]);
    expect(
      parseCheckoutBody(JSON.stringify({ product_id: PRODUCT, scan_id_right: RIGHT })),
    ).toEqual([
      {
        product_id: PRODUCT,
        scan_id_left: null,
        scan_id_right: RIGHT,
        colors: {},
        placement: null,
      },
    ]);
  });

  it('accepts a cart, repeats included', () => {
    const items = [ok, ok, { ...ok, scan_id_right: RIGHT }];
    expect(parseCheckoutBody(JSON.stringify({ items }))).toEqual(
      items.map((item) => ({ ...item, colors: {}, placement: null })),
    );
    const full = Array.from({ length: MAX_CHECKOUT_ITEMS }, () => ok);
    expect(parseCheckoutBody(JSON.stringify({ items: full }))).toHaveLength(MAX_CHECKOUT_ITEMS);
  });

  it.each([
    ['an empty cart', { items: [] }],
    ['more than fit in one payment', { items: Array(MAX_CHECKOUT_ITEMS + 1).fill(ok) }],
    ['a cart that is not a list', { items: ok }],
    ['one bad item among good ones', { items: [ok, { ...ok, product_id: 'x' }] }],
    ['nested carts', { items: [{ items: [ok] }] }],
  ])('rejects %s', (_label, body) => {
    expect(parseCheckoutBody(JSON.stringify(body))).toBeNull();
  });

  it.each([
    ['not json', '{'],
    ['an array', '[]'],
    ['no scans', JSON.stringify({ ...ok, scan_id_left: null })],
    ['the same scan twice', JSON.stringify({ ...ok, scan_id_right: LEFT })],
    ['a bad product id', JSON.stringify({ ...ok, product_id: 'x' })],
    ['a non-string scan id', JSON.stringify({ ...ok, scan_id_left: 7 })],
    ['a missing product', JSON.stringify({ scan_id_left: LEFT })],
  ])('rejects %s', (_label, raw) => {
    expect(parseCheckoutBody(raw)).toBeNull();
  });
});

describe('bearerToken', () => {
  it('extracts the token and rejects anything else', () => {
    expect(bearerToken('Bearer abc.def')).toBe('abc.def');
    expect(bearerToken('Basic abc')).toBeNull();
    expect(bearerToken(null)).toBeNull();
    expect(bearerToken(`Bearer ${'x'.repeat(9000)}`)).toBeNull();
  });
});

describe('CORS', () => {
  const allowed = ['https://app.zells.com'];

  it('echoes an allowed origin and never uses *', () => {
    expect(corsHeaders('https://app.zells.com', allowed)).toEqual({
      Vary: 'Origin',
      'Access-Control-Allow-Origin': 'https://app.zells.com',
    });
    expect(preflightHeaders('https://app.zells.com', allowed)).toMatchObject({
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, content-type',
    });
  });

  it('sends no allow headers for a disallowed or missing origin', () => {
    for (const origin of ['https://evil.example', 'https://app.zells.com.evil.example', null]) {
      expect(corsHeaders(origin, allowed)).toEqual({ Vary: 'Origin' });
      expect(preflightHeaders(origin, allowed)).toEqual({ Vary: 'Origin' });
    }
  });
});

describe('readCappedText', () => {
  const stream = (text: string) => new Response(text).body;

  it('reads a body within the cap', async () => {
    expect(await readCappedText(stream('{"a":1}'), MAX_CHECKOUT_BODY_BYTES)).toBe('{"a":1}');
    expect(await readCappedText(null, 10)).toBe('');
  });

  it('returns null for a body over the cap', async () => {
    expect(
      await readCappedText(
        stream('x'.repeat(MAX_CHECKOUT_BODY_BYTES + 1)),
        MAX_CHECKOUT_BODY_BYTES,
      ),
    ).toBeNull();
  });
});

describe('checkout env readers', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it('parses comma lists and defaults shipping to US', () => {
    process.env.CHECKOUT_ALLOWED_ORIGINS = ' https://app.zells.com, http://localhost:8081 ,';
    process.env.SITE_URL = 'https://zells.com/';
    delete process.env.STRIPE_SHIPPING_COUNTRIES;
    expect(getCheckoutAllowedOrigins()).toEqual(['https://app.zells.com', 'http://localhost:8081']);
    expect(getSiteUrl()).toBe('https://zells.com');
    expect(getStripeShippingCountries()).toEqual(['US']);
    process.env.STRIPE_SHIPPING_COUNTRIES = 'us, ca';
    expect(getStripeShippingCountries()).toEqual(['US', 'CA']);
  });
});

const SESSION_PRODUCT: CheckoutProduct = {
  id: PRODUCT,
  name: 'Custom Shin Guard',
  base_price_cents: 8900,
  currency: 'usd',
  active: true,
  availability: 'available',
  sizing_modes: ['custom'],
  color_options: [],
};

const SESSION_CONFIG: CheckoutConfig = {
  configured: true,
  siteUrl: 'https://zells.com',
  shippingCountries: ['US', 'CA'],
};

// Frozen before the env gates existed: with every gate off, the params must
// stay exactly this, key for key.
const BASELINE_PARAMS = {
  mode: 'payment',
  allowed_payment_method_types: ['card'],
  line_items: [
    {
      price_data: {
        currency: 'usd',
        unit_amount: 8900,
        product_data: { name: 'Custom Shin Guard' },
      },
      quantity: 2,
    },
  ],
  client_reference_id: ORDER,
  metadata: { order_id: ORDER },
  customer_email: 'kid@example.com',
  shipping_address_collection: { allowed_countries: ['US', 'CA'] },
  success_url: `https://zells.com/checkout/success?order=${ORDER}`,
  cancel_url: `https://zells.com/checkout/cancelled?order=${ORDER}`,
  expires_at: Math.floor(NOW.getTime() / 1000) + SESSION_TTL_SECONDS,
};

describe('buildSessionParams, all gates off', () => {
  it('produces exactly the pre-gate params', () => {
    const params = buildSessionParams({
      lines: [{ orderId: ORDER, product: SESSION_PRODUCT, price: priceOrder(SESSION_PRODUCT, 2) }],
      email: 'kid@example.com',
      config: SESSION_CONFIG,
      now: NOW,
    });
    expect(params).toStrictEqual(BASELINE_PARAMS);
    expect(Object.keys(params)).toEqual(Object.keys(BASELINE_PARAMS));
  });

  it('is the same when the off gates are passed explicitly', () => {
    const params = buildSessionParams({
      lines: [{ orderId: ORDER, product: SESSION_PRODUCT, price: priceOrder(SESSION_PRODUCT, 2) }],
      email: 'kid@example.com',
      config: { ...SESSION_CONFIG, gates: CHECKOUT_GATES_OFF },
      gates: CHECKOUT_GATES_OFF,
      now: NOW,
    });
    expect(params).toStrictEqual(BASELINE_PARAMS);
  });
});

describe('buildSessionParams gates', () => {
  const build = (gates: Partial<CheckoutGates>) =>
    buildSessionParams({
      lines: [{ orderId: ORDER, product: SESSION_PRODUCT, price: priceOrder(SESSION_PRODUCT, 2) }],
      email: 'kid@example.com',
      config: SESSION_CONFIG,
      gates: { ...CHECKOUT_GATES_OFF, ...gates },
      now: NOW,
    });

  it('automatic tax adds only automatic_tax and keeps the shipping address it taxes on', () => {
    expect(build({ automaticTax: true })).toStrictEqual({
      ...BASELINE_PARAMS,
      automatic_tax: { enabled: true },
    });
  });

  it('shipping rates add shipping_options in the configured order', () => {
    expect(build({ shippingRateIds: ['shr_b', 'shr_a'] })).toStrictEqual({
      ...BASELINE_PARAMS,
      shipping_options: [{ shipping_rate: 'shr_b' }, { shipping_rate: 'shr_a' }],
    });
  });

  it('terms consent adds only consent_collection', () => {
    expect(build({ termsConsent: true })).toStrictEqual({
      ...BASELINE_PARAMS,
      consent_collection: { terms_of_service: 'required' },
    });
  });

  it('promotion codes add only allow_promotion_codes', () => {
    expect(build({ allowPromotionCodes: true })).toStrictEqual({
      ...BASELINE_PARAMS,
      allow_promotion_codes: true,
    });
  });

  it('all gates on together leave the line items and pricing untouched', () => {
    const params = build({
      automaticTax: true,
      shippingRateIds: ['shr_std', 'shr_exp'],
      termsConsent: true,
      allowPromotionCodes: true,
    });
    expect(params).toStrictEqual({
      ...BASELINE_PARAMS,
      automatic_tax: { enabled: true },
      shipping_options: [{ shipping_rate: 'shr_std' }, { shipping_rate: 'shr_exp' }],
      consent_collection: { terms_of_service: 'required' },
      allow_promotion_codes: true,
    });
  });

  it('uses the configured shipping countries for address collection', () => {
    const params = buildSessionParams({
      lines: [{ orderId: ORDER, product: SESSION_PRODUCT, price: priceOrder(SESSION_PRODUCT, 1) }],
      email: null,
      config: { ...SESSION_CONFIG, shippingCountries: ['GB'] },
      gates: { ...CHECKOUT_GATES_OFF, shippingRateIds: ['shr_uk'] },
      now: NOW,
    });
    expect(params.shipping_address_collection).toEqual({ allowed_countries: ['GB'] });
    expect(params).not.toHaveProperty('customer_email');
  });
});

describe('handleCheckout gates from env', () => {
  const NAMES = [
    'STRIPE_AUTOMATIC_TAX',
    'STRIPE_SHIPPING_RATE_IDS',
    'STRIPE_TERMS_CONSENT',
    'STRIPE_ALLOW_PROMOTION_CODES',
  ];
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });
  const clear = () => {
    for (const name of NAMES) {
      delete process.env[name];
    }
  };

  it('sends the baseline params when no gate variable is set', async () => {
    clear();
    const { deps, log } = setup();
    expect((await handleCheckout(deps())).status).toBe(200);
    expect(log.stripeCalls[0]!.params).toStrictEqual(BASELINE_PARAMS);
  });

  it('applies gates read from env when config carries none', async () => {
    clear();
    process.env.STRIPE_AUTOMATIC_TAX = 'true';
    process.env.STRIPE_SHIPPING_RATE_IDS = 'shr_std';
    const { deps, log } = setup();
    expect((await handleCheckout(deps())).status).toBe(200);
    expect(log.stripeCalls[0]!.params).toStrictEqual({
      ...BASELINE_PARAMS,
      automatic_tax: { enabled: true },
      shipping_options: [{ shipping_rate: 'shr_std' }],
    });
  });

  it('prefers gates passed in config over env', async () => {
    clear();
    process.env.STRIPE_ALLOW_PROMOTION_CODES = 'true';
    const { deps, log } = setup();
    await handleCheckout(
      deps({
        config: { ...SESSION_CONFIG, gates: { ...CHECKOUT_GATES_OFF, termsConsent: true } },
      }),
    );
    expect(log.stripeCalls[0]!.params).toStrictEqual({
      ...BASELINE_PARAMS,
      consent_collection: { terms_of_service: 'required' },
    });
  });

  it('throws on a bad gate value before any order or session exists', async () => {
    clear();
    process.env.STRIPE_TERMS_CONSENT = '1';
    const { deps, log } = setup();
    await expect(handleCheckout(deps())).rejects.toThrow(EnvConfigError);
    await expect(handleCheckout(deps())).rejects.toThrow(/^STRIPE_TERMS_CONSENT /);
    expect(log.inserted).toEqual([]);
    expect(log.stripeCalls).toEqual([]);
  });

  it('a bad gate value does not mask payments_not_configured', async () => {
    clear();
    process.env.STRIPE_SHIPPING_RATE_IDS = 'not-a-rate';
    const { deps } = setup();
    expect(
      await handleCheckout(
        deps({ config: { configured: false, siteUrl: '', shippingCountries: ['US'] } }),
      ),
    ).toEqual({ status: 501, body: { error: 'payments_not_configured' } });
  });
});

describe('handleCheckout', () => {
  it('creates the order and a Stripe session for a valid pair', async () => {
    const { deps, log } = setup();
    const result = await handleCheckout(deps());

    expect(result).toEqual({
      status: 200,
      body: { url: 'https://checkout.stripe.com/c/pay/cs_test_1', order_id: ORDER },
    });
    expect(log.inserted).toEqual([
      {
        id: ORDER,
        checkout_size: 1,
        user_id: USER,
        product_id: PRODUCT,
        scan_id_left: LEFT,
        scan_id_right: RIGHT,
        colors: null,
        placement: null,
        status: 'pending_payment',
        amount_cents: 17800,
      },
    ]);
    expect(log.pendingQuery).toEqual([[USER, '2026-09-29T12:00:00.000Z']]);
    expect(log.stripeCalls).toHaveLength(1);
    expect(log.stripeCalls[0]!.options).toEqual({ idempotencyKey: `checkout-${ORDER}` });
    expect(log.stripeCalls[0]!.params).toEqual({
      mode: 'payment',
      allowed_payment_method_types: ['card'],
      line_items: [
        {
          price_data: {
            currency: 'usd',
            unit_amount: 8900,
            product_data: { name: 'Custom Shin Guard' },
          },
          quantity: 2,
        },
      ],
      client_reference_id: ORDER,
      metadata: { order_id: ORDER },
      customer_email: 'kid@example.com',
      shipping_address_collection: { allowed_countries: ['US', 'CA'] },
      success_url: `https://zells.com/checkout/success?order=${ORDER}`,
      cancel_url: `https://zells.com/checkout/cancelled?order=${ORDER}`,
      expires_at: Math.floor(NOW.getTime() / 1000) + SESSION_TTL_SECONDS,
    });
    expect(log.sessionWrites).toEqual([[ORDER, 'cs_test_1']]);
    expect(log.deleted).toEqual([]);
  });

  it('prices a single leg as one guard', async () => {
    const { deps, log } = setup();
    await handleCheckout(
      deps({ rawBody: JSON.stringify({ product_id: PRODUCT, scan_id_left: LEFT }) }),
    );
    expect(log.inserted[0]!.amount_cents).toBe(8900);
    expect(log.inserted[0]!.scan_id_right).toBeNull();
  });

  it('omits customer_email when the user has none', async () => {
    const { deps, log } = setup({ user: { id: USER, email: null, is_anonymous: false } });
    await handleCheckout(deps());
    expect(log.stripeCalls[0]!.params).not.toHaveProperty('customer_email');
  });

  it('501s when payments are not configured, before touching anything', async () => {
    const { deps, log } = setup();
    const result = await handleCheckout(
      deps({ config: { configured: false, siteUrl: '', shippingCountries: ['US'] } }),
    );
    expect(result).toEqual({ status: 501, body: { error: 'payments_not_configured' } });
    expect(log.inserted).toEqual([]);
  });

  it.each([
    ['no header', null],
    ['a non-bearer header', 'Basic abc'],
    ['a token the Auth server rejects', 'Bearer bad-token'],
  ])('401s on %s', async (_label, authorization) => {
    const { deps } = setup();
    expect(await handleCheckout(deps({ authorization }))).toEqual({
      status: 401,
      body: { error: 'unauthorized' },
    });
  });

  it('403s a guest (anonymous) user', async () => {
    const { deps, log } = setup({ user: { id: USER, email: null, is_anonymous: true } });
    expect(await handleCheckout(deps())).toEqual({
      status: 403,
      body: { error: 'account_required' },
    });
    expect(log.inserted).toEqual([]);
  });

  it('409s a member whose account deletion is pending, before any order exists', async () => {
    const { deps, log } = setup({ deleting: true });
    expect(await handleCheckout(deps())).toEqual({
      status: 409,
      body: { error: 'account_deleting' },
    });
    expect(log.inserted).toEqual([]);
    expect(log.stripeCalls).toEqual([]);
  });

  it('400s a bad body and an oversize body', async () => {
    const { deps, log } = setup();
    expect((await handleCheckout(deps({ rawBody: '{"product_id":1}' }))).body).toEqual({
      error: 'invalid_request',
    });
    expect(await handleCheckout(deps({ rawBody: null }))).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });
    expect(log.inserted).toEqual([]);
  });

  it('409s a missing, archived or not purchasable product', async () => {
    for (const product of [
      null,
      { active: false },
      { availability: 'coming_soon' },
      { availability: 'paused' },
      { availability: 'sold_out' },
      { sizing_modes: ['preset_m'] },
      { active: false, availability: 'available' },
    ]) {
      const { deps, log } = setup({ product });
      expect(await handleCheckout(deps())).toEqual({
        status: 409,
        body: { error: 'product_unavailable' },
      });
      expect(log.inserted).toEqual([]);
      expect(log.stripeCalls).toEqual([]);
    }
  });

  it('sells an available product that offers custom fit among other modes', async () => {
    const { deps, log } = setup({ product: { sizing_modes: ['custom', 'preset_s'] } });
    expect((await handleCheckout(deps())).status).toBe(200);
    expect(log.inserted).toHaveLength(1);
  });

  it.each([
    ['a wrong leg', { scans: [scan(LEFT, 'R'), scan(RIGHT, 'R')] }],
    ['another user scan', { scans: [scan(LEFT, 'L', { user_id: OTHER }), scan(RIGHT, 'R')] }],
    [
      'a deleted scan',
      { scans: [scan(LEFT, 'L'), scan(RIGHT, 'R', { deleted_at: '2026-09-01T00:00:00Z' })] },
    ],
    [
      'a scan that is not ready',
      { scans: [scan(LEFT, 'L', { status: 'processing' }), scan(RIGHT, 'R')] },
    ],
    ['a scan with no validated measurements', { validated: [LEFT] }],
    ['a scan that does not exist', { scans: [scan(LEFT, 'L')] }],
  ])('409s %s', async (_label, opts) => {
    const { deps, log } = setup(opts);
    expect(await handleCheckout(deps())).toEqual({
      status: 409,
      body: { error: 'scan_not_orderable' },
    });
    expect(log.inserted).toEqual([]);
    expect(log.stripeCalls).toEqual([]);
  });

  it('429s at the pending-order cap and allows one below it', async () => {
    const capped = setup({ pending: PENDING_CHECKOUT_CAP });
    expect(await handleCheckout(capped.deps())).toEqual({
      status: 429,
      body: { error: 'too_many_pending' },
    });
    expect(capped.log.inserted).toEqual([]);

    const under = setup({ pending: PENDING_CHECKOUT_CAP - 1 });
    expect((await handleCheckout(under.deps())).status).toBe(200);
  });

  it('502s a Stripe failure, removes the order and writes no session id', async () => {
    const { deps, log } = setup({ stripeFails: true });
    expect(await handleCheckout(deps())).toEqual({ status: 502, body: { error: 'stripe_error' } });
    expect(log.inserted).toHaveLength(1);
    expect(log.sessionWrites).toEqual([]);
    expect(log.deleted).toEqual([ORDER]);
  });

  it('withholds the URL when the session id cannot be stored', async () => {
    const { deps, log } = setup({ sessionWriteFails: true });
    const result = await handleCheckout(deps());
    expect(result).toEqual({ status: 500, body: { error: 'internal_error' } });
    expect(JSON.stringify(result)).not.toContain('checkout.stripe.com');
    expect(log.deleted).toEqual([ORDER]);
  });
});

describe('handleCheckout with a cart', () => {
  const pair = { scan_id_left: LEFT, scan_id_right: RIGHT };
  const cart = JSON.stringify({
    items: [
      { product_id: PRODUCT, ...pair },
      { product_id: PRODUCT2, ...pair },
      { product_id: PRODUCT, scan_id_left: LEFT },
    ],
  });
  const catalog = { [PRODUCT2]: { name: 'Shield', base_price_cents: 5000 } };

  it('makes one order per guard and one payment for all of them', async () => {
    const { deps, log } = setup({ catalog });
    expect(await handleCheckout(deps({ rawBody: cart }))).toEqual({
      status: 200,
      body: { url: 'https://checkout.stripe.com/c/pay/cs_test_1', order_id: ORDER },
    });
    expect(
      log.inserted.map((o) => [
        o.id,
        o.product_id,
        o.scan_id_right,
        o.amount_cents,
        o.checkout_size,
      ]),
    ).toEqual([
      [ORDER, PRODUCT, RIGHT, 17800, 3],
      [ORDER2, PRODUCT2, RIGHT, 10000, 3],
      [ORDER3, PRODUCT, null, 8900, 3],
    ]);
    expect(log.stripeCalls).toHaveLength(1);
    const line = (name: string, unit_amount: number, quantity: number) => ({
      price_data: { currency: 'usd', unit_amount, product_data: { name } },
      quantity,
    });
    expect(log.stripeCalls[0]!.params).toEqual({
      ...BASELINE_PARAMS,
      line_items: [
        line('Custom Shin Guard', 8900, 2),
        line('Shield', 5000, 2),
        line('Custom Shin Guard', 8900, 1),
      ],
      metadata: { order_ids: [ORDER, ORDER2, ORDER3].join(',') },
    });
    expect(log.sessionWrites).toEqual([ORDER, ORDER2, ORDER3].map((id) => [id, 'cs_test_1']));
  });

  it.each([
    ['a guard that is not on sale', { availability: 'coming_soon' }, 'product_unavailable', 409],
    ['a second currency', { currency: 'eur' }, 'invalid_request', 400],
  ])('refuses the whole cart over %s', async (_label, patch, error, status) => {
    const { deps, log } = setup({ catalog: { [PRODUCT2]: patch } });
    expect(await handleCheckout(deps({ rawBody: cart }))).toEqual({ status, body: { error } });
    expect(log.inserted).toEqual([]);
    expect(log.stripeCalls).toEqual([]);
  });

  it('refuses a cart where one guard is for a scan that is not theirs', async () => {
    const { deps, log } = setup({
      catalog,
      scans: [scan(LEFT, 'L'), scan(RIGHT, 'R', { user_id: OTHER })],
    });
    expect((await handleCheckout(deps({ rawBody: cart }))).body).toEqual({
      error: 'scan_not_orderable',
    });
    expect(log.inserted).toEqual([]);
  });

  it('removes every order when Stripe fails', async () => {
    const { deps, log } = setup({ catalog, stripeFails: true });
    expect((await handleCheckout(deps({ rawBody: cart }))).status).toBe(502);
    expect(log.deleted).toEqual([ORDER, ORDER2, ORDER3]);
  });
});

describe('supabaseCheckoutStore', () => {
  it('counts a cart as one unpaid checkout', async () => {
    const rows = [
      { id: 'a', stripe_checkout_session_id: 'cs_1' },
      { id: 'b', stripe_checkout_session_id: 'cs_1' },
      { id: 'c', stripe_checkout_session_id: 'cs_2' },
      { id: 'd', stripe_checkout_session_id: null },
    ];
    const query: Record<string, unknown> = {
      then: (resolve: (r: unknown) => void) => resolve({ data: rows, error: null }),
    };
    for (const op of ['select', 'eq', 'gte', 'limit']) {
      query[op] = () => query;
    }
    const store = supabaseCheckoutStore({ from: () => query } as never);
    expect(await store.countPendingSince(USER, NOW.toISOString())).toBe(3);
  });
});

describe('checkout colors', () => {
  const PARTS = [
    {
      id: 'shell',
      name: 'Shell',
      colors: [
        { id: 'black', name: 'Black', hex: '#111111' },
        { id: 'white', name: 'White', hex: '#ffffff' },
      ],
    },
    { id: 'liner', name: 'Liner', colors: [{ id: 'red', name: 'Red', hex: '#b0362c' }] },
  ];
  const body = (colors?: unknown) =>
    JSON.stringify({ product_id: PRODUCT, scan_id_left: LEFT, scan_id_right: null, colors });

  it('stores a snapshot from the catalog and names the colors on the Stripe page', async () => {
    const { deps, log } = setup({ product: { color_options: PARTS } });
    const rawBody = body({ shell: 'white', liner: 'red' });
    expect((await handleCheckout(deps({ rawBody }))).status).toBe(200);
    expect(log.inserted[0]!.colors).toEqual([
      { part: 'shell', part_name: 'Shell', color: 'white', color_name: 'White', hex: '#ffffff' },
      { part: 'liner', part_name: 'Liner', color: 'red', color_name: 'Red', hex: '#b0362c' },
    ]);
    expect(log.stripeCalls[0]!.params).toMatchObject({
      line_items: [{ price_data: { product_data: { description: 'Shell: White, Liner: Red' } } }],
    });
  });

  it.each([
    ['no picks', undefined],
    ['a part left out', { shell: 'white' }],
    ['a withdrawn color', { shell: 'gold', liner: 'red' }],
    ['a part it does not have', { shell: 'white', liner: 'red', strap: 'red' }],
  ])('refuses %s before any order or charge', async (_label, colors) => {
    const { deps, log } = setup({ product: { color_options: PARTS } });
    expect(await handleCheckout(deps({ rawBody: body(colors) }))).toEqual({
      status: 409,
      body: { error: 'color_unavailable' },
    });
    expect(log.inserted).toEqual([]);
    expect(log.stripeCalls).toEqual([]);
  });

  it('stores no colors for a product that offers none', async () => {
    const { deps, log } = setup();
    expect((await handleCheckout(deps({ rawBody: body({}) }))).status).toBe(200);
    expect(log.inserted[0]!.colors).toBeNull();
  });

  it.each([
    ['a list', ['white']],
    ['text', 'white'],
    ['a nested value', { shell: { id: 'x' } }],
  ])('rejects %s as picks', (_label, colors) => {
    expect(parseCheckoutBody(body(colors))).toBeNull();
  });
});

describe('checkout placement', () => {
  const body = (placement?: unknown) =>
    JSON.stringify({ product_id: PRODUCT, scan_id_left: LEFT, scan_id_right: null, placement });

  it('keeps where the customer put the guard', async () => {
    const { deps, log } = setup();
    const placement = { size: 0.8, up: 0.05, around: -0.1 };
    expect((await handleCheckout(deps({ rawBody: body(placement) }))).status).toBe(200);
    expect(log.inserted[0]!.placement).toEqual(placement);
  });

  it.each([
    ['over the knee', { size: 1.15, up: 0.3, around: 0 }],
    ['too big', { size: 3, up: 0, around: 0 }],
    ['half a placement', { size: 1 }],
    ['text', 'left a bit'],
  ])('refuses one %s before any order or charge', async (_label, placement) => {
    const { deps, log } = setup();
    expect((await handleCheckout(deps({ rawBody: body(placement) }))).status).toBe(400);
    expect(log.inserted).toEqual([]);
    expect(log.stripeCalls).toEqual([]);
  });
});
