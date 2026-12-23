import { randomUUID } from 'node:crypto';

import type { SupabaseClient } from '@supabase/supabase-js';
import type { OrderStatus, ScanStatus } from '@forms/shared';
import { MAX_CHECKOUT_ITEMS } from '@forms/shared/checkout';
import {
  colorsLabel,
  orderColors,
  toColorOptions,
  type ColorPicks,
  type OrderColor,
} from '@forms/shared/colors';
import { orderPlacement, type Placement } from '@forms/shared/placement';
import type Stripe from 'stripe';

import { hasDeletionRequest } from './account-deletion';
import { isPurchasable } from './catalog';
import { CHECKOUT_GATES_OFF, getCheckoutGates, type CheckoutGates } from './env';
import { isUuid } from './shop';

/**
 * POST /api/checkout logic: who may buy, what they may buy, what it costs,
 * and the Stripe Checkout Session that collects it. Framework-free and
 * dependency-injected (same shape as stl.ts) so every branch is unit tested
 * with fakes; app/api/checkout/route.ts only wires the real clients.
 *
 * A request is one guard or pair, or a cart of up to MAX_CHECKOUT_ITEMS. Each
 * becomes its own order; they share one Checkout Session (0030).
 *
 * Trust: the caller supplies ids only (colors included). Ownership, leg, scan
 * readiness, product state, the colors on offer and the price are all re-derived here from the database via
 * the SERVICE ROLE store, never taken from the request.
 */

// A full cart, each item with a color for every part (colors.ts limits).
export const MAX_CHECKOUT_BODY_BYTES = 8192;
// Bounds abandoned checkouts per user (each one holds a Stripe session). A cart
// counts once, however many orders are in it.
export const PENDING_CHECKOUT_CAP = 5;
export const PENDING_WINDOW_MS = 24 * 60 * 60 * 1000;
// Stripe's floor for expires_at is 30 minutes after creation; the extra
// minute absorbs clock skew between this server and Stripe.
export const SESSION_TTL_SECONDS = 31 * 60;
const MAX_TOKEN_LENGTH = 8192;

export type CheckoutErrorCode =
  | 'invalid_request'
  | 'unauthorized'
  | 'account_required'
  | 'account_deleting'
  | 'product_unavailable'
  | 'color_unavailable'
  | 'scan_not_orderable'
  | 'too_many_pending'
  | 'payments_not_configured'
  | 'stripe_error'
  | 'internal_error';

export const CHECKOUT_ERROR_STATUS: Record<CheckoutErrorCode, number> = {
  invalid_request: 400,
  unauthorized: 401,
  account_required: 403,
  account_deleting: 409,
  product_unavailable: 409,
  color_unavailable: 409,
  scan_not_orderable: 409,
  too_many_pending: 429,
  payments_not_configured: 501,
  stripe_error: 502,
  internal_error: 500,
};

export interface CheckoutResult {
  status: number;
  body: { url: string; order_id: string } | { error: CheckoutErrorCode };
}

function fail(code: CheckoutErrorCode): CheckoutResult {
  return { status: CHECKOUT_ERROR_STATUS[code], body: { error: code } };
}

// ---------------------------------------------------------------------------
// Pure pieces.
// ---------------------------------------------------------------------------

export interface CheckoutItem {
  product_id: string;
  scan_id_left: string | null;
  scan_id_right: string | null;
  /** Part id to color id; {} when the product offers no colors. */
  colors: ColorPicks;
  /** Where the customer put the guard; null as designed. */
  placement: Placement | null;
}

function parsePicks(value: unknown): ColorPicks | null {
  if (value === null || value === undefined) {
    return {};
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return Object.values(value).every((id) => typeof id === 'string') ? (value as ColorPicks) : null;
}

function optionalUuid(value: unknown): string | null | undefined {
  if (value === null || value === undefined) {
    return null;
  }
  return typeof value === 'string' && isUuid(value) ? value.toLowerCase() : undefined;
}

/** Null when the body is not a valid checkout request: one item, or `{ items }`. */
export function parseCheckoutBody(raw: string): CheckoutItem[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const list =
    typeof parsed === 'object' && parsed !== null && 'items' in parsed ? parsed.items : [parsed];
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_CHECKOUT_ITEMS) {
    return null;
  }
  const items = list.map(parseItem);
  return items.every((item) => item !== null) ? items : null;
}

function parseItem(value: unknown): CheckoutItem | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const body = value as Record<string, unknown>;
  const productId = optionalUuid(body.product_id);
  const left = optionalUuid(body.scan_id_left);
  const right = optionalUuid(body.scan_id_right);
  const colors = parsePicks(body.colors);
  const placement = orderPlacement(body.placement);
  if (
    !productId ||
    left === undefined ||
    right === undefined ||
    !colors ||
    placement === undefined
  ) {
    return null;
  }
  if ((left === null && right === null) || left === right) {
    return null;
  }
  return { product_id: productId, scan_id_left: left, scan_id_right: right, colors, placement };
}

export interface OrderPrice {
  unit_amount_cents: number;
  quantity: number;
  amount_cents: number;
}

/**
 * THE single place order pricing is decided. Each leg is a separate printed
 * guard, so a pair costs twice the base price. The Stripe line item and the
 * amount stored on the order (which the webhook RPC checks the paid total
 * against) both derive from this; change pricing here and nowhere else.
 */
export function priceOrder(product: { base_price_cents: number }, legs: number): OrderPrice {
  return {
    unit_amount_cents: product.base_price_cents,
    quantity: legs,
    amount_cents: product.base_price_cents * legs,
  };
}

/** "Bearer <token>" -> token, or null. */
export function bearerToken(header: string | null): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(header?.trim() ?? '');
  if (!match || match[1]!.length > MAX_TOKEN_LENGTH) {
    return null;
  }
  return match[1]!;
}

/**
 * CORS for the Expo web build. Exact-origin allowlist, never '*'. Native app
 * requests carry no Origin and need no headers. Auth is a bearer token, not a
 * cookie, so a disallowed origin gains nothing; it just gets no ACAO header.
 */
export function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  const headers: Record<string, string> = { Vary: 'Origin' };
  if (origin && allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

export function preflightHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  const headers = corsHeaders(origin, allowed);
  if (headers['Access-Control-Allow-Origin']) {
    headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'authorization, content-type';
    headers['Access-Control-Max-Age'] = '600';
  }
  return headers;
}

/**
 * Read at most maxBytes from a request body stream. Null when the body is
 * larger, so an oversized upload is cut off instead of buffered whole.
 */
export async function readCappedText(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<string | null> {
  if (!body) {
    return '';
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

// ---------------------------------------------------------------------------
// Seams.
// ---------------------------------------------------------------------------

export interface CheckoutUser {
  id: string;
  email: string | null;
  is_anonymous: boolean;
}

export interface CheckoutProduct {
  id: string;
  name: string;
  base_price_cents: number;
  currency: string;
  active: boolean;
  // Migration 0022: only an available product that sells custom fit is
  // purchasable here (lib/catalog.ts isPurchasable).
  availability: string;
  sizing_modes: string[];
  // Migration 0027; read through toColorOptions.
  color_options: unknown;
}

export interface CheckoutScan {
  id: string;
  user_id: string;
  leg: string;
  status: string;
  deleted_at: string | null;
}

export interface NewOrder {
  id: string;
  user_id: string;
  product_id: string;
  scan_id_left: string | null;
  scan_id_right: string | null;
  status: OrderStatus;
  amount_cents: number;
  /** Snapshot of the picks (0027); null when the product offers no colors. */
  colors: OrderColor[] | null;
  /** Size and place on the legs (0032); null as designed. */
  placement: Placement | null;
  /** Orders in this payment, this one included (0030). */
  checkout_size: number;
}

/** The database access checkout needs; production impl below, fakes in tests. */
export interface CheckoutStore {
  /** The user asked to delete their account (0012 account_deletion_requests). */
  hasDeletionRequest(userId: string): Promise<boolean>;
  getProduct(id: string): Promise<CheckoutProduct | null>;
  getScans(ids: string[]): Promise<CheckoutScan[]>;
  /** Of `ids`, the scans that have at least one validated measurements row. */
  validatedScanIds(ids: string[]): Promise<string[]>;
  /** Unpaid checkouts, not orders: a cart counts once. */
  countPendingSince(userId: string, sinceIso: string): Promise<number>;
  /** All or none, like the two below. */
  insertOrders(orders: NewOrder[]): Promise<void>;
  setCheckoutSession(orderIds: string[], sessionId: string): Promise<void>;
  deleteOrders(orderIds: string[]): Promise<void>;
}

export interface CheckoutStripe {
  checkout: {
    sessions: {
      create(
        params: Stripe.Checkout.SessionCreateParams,
        options: { idempotencyKey: string },
      ): Promise<{ id: string; url: string | null }>;
    };
  };
}

export interface CheckoutConfig {
  /** Stripe key, Supabase anon + service role, and SITE_URL all present. */
  configured: boolean;
  siteUrl: string;
  shippingCountries: string[];
  /**
   * Optional Checkout features. Absent: read from env per request by
   * getCheckoutGates, which throws on a bad value before any order exists.
   */
  gates?: CheckoutGates;
}

export interface CheckoutDeps {
  authorization: string | null;
  /** The request body, or null when it exceeded MAX_CHECKOUT_BODY_BYTES. */
  rawBody: string | null;
  config: CheckoutConfig;
  verifyToken(token: string): Promise<CheckoutUser | null>;
  getStore(): CheckoutStore;
  getStripe(): CheckoutStripe;
  now?: () => Date;
  newId?: () => string;
}

const PENDING: OrderStatus = 'pending_payment';
const READY: ScanStatus = 'ready';

// ---------------------------------------------------------------------------
// Handler.
// ---------------------------------------------------------------------------

export async function handleCheckout(deps: CheckoutDeps): Promise<CheckoutResult> {
  if (!deps.config.configured) {
    return fail('payments_not_configured');
  }
  const gates = deps.config.gates ?? getCheckoutGates();
  if (deps.rawBody === null) {
    return fail('invalid_request');
  }

  const token = bearerToken(deps.authorization);
  const user = token ? await deps.verifyToken(token) : null;
  if (!user) {
    return fail('unauthorized');
  }
  if (user.is_anonymous) {
    return fail('account_required');
  }

  const items = parseCheckoutBody(deps.rawBody);
  if (!items) {
    return fail('invalid_request');
  }

  const store = deps.getStore();
  // The service role skips the RLS check that refuses orders during account
  // deletion, so it is repeated here: the deletion worker would otherwise
  // delete the user while this session is still payable.
  if (await store.hasDeletionRequest(user.id)) {
    return fail('account_deleting');
  }

  const productIds = [...new Set(items.map((item) => item.product_id))];
  const products = await Promise.all(productIds.map((id) => store.getProduct(id)));
  const lines: (CheckoutLine & { colors: OrderColor[] })[] = [];
  for (const item of items) {
    const product = products[productIds.indexOf(item.product_id)];
    // Archived, coming soon, paused, or no custom fit: refused here because the
    // service role sees every product, whatever the shop lists.
    if (!product || !isPurchasable(product)) {
      return fail('product_unavailable');
    }
    // Refused rather than defaulted: a color can be withdrawn while the app is
    // open, and nobody should pay for one they did not choose.
    const colors = orderColors(toColorOptions(product.color_options), item.colors);
    if (!colors) {
      return fail('color_unavailable');
    }
    const legs = [item.scan_id_left, item.scan_id_right].filter((id) => id !== null).length;
    lines.push({
      orderId: (deps.newId ?? randomUUID)(),
      product,
      colors,
      price: priceOrder(product, legs),
    });
  }
  // Stripe takes one currency per payment.
  if (new Set(lines.map((line) => line.product.currency)).size > 1) {
    return fail('invalid_request');
  }

  const wanted = items.flatMap((item) => [
    ...(item.scan_id_left ? [{ id: item.scan_id_left, leg: 'L' }] : []),
    ...(item.scan_id_right ? [{ id: item.scan_id_right, leg: 'R' }] : []),
  ]);
  const ids = [...new Set(wanted.map((w) => w.id))];
  const [scans, validated] = await Promise.all([store.getScans(ids), store.validatedScanIds(ids)]);
  // One code for every reason (including "not yours") so the response never
  // confirms that someone else's scan id exists.
  const orderable = wanted.every(({ id, leg }) => {
    const scan = scans.find((s) => s.id === id);
    return (
      scan !== undefined &&
      scan.user_id === user.id &&
      scan.leg === leg &&
      scan.deleted_at === null &&
      scan.status === READY &&
      validated.includes(id)
    );
  });
  if (!orderable) {
    return fail('scan_not_orderable');
  }

  const now = (deps.now ?? (() => new Date()))();
  // ponytail: count-then-insert is not atomic, so parallel requests can pass
  // the cap by a few; a per-user advisory lock in an RPC if that is abused.
  const pending = await store.countPendingSince(
    user.id,
    new Date(now.getTime() - PENDING_WINDOW_MS).toISOString(),
  );
  if (pending >= PENDING_CHECKOUT_CAP) {
    return fail('too_many_pending');
  }

  const orderIds = lines.map((line) => line.orderId);
  await store.insertOrders(
    lines.map((line, i) => ({
      id: line.orderId,
      user_id: user.id,
      product_id: line.product.id,
      scan_id_left: items[i]!.scan_id_left,
      scan_id_right: items[i]!.scan_id_right,
      status: PENDING,
      amount_cents: line.price.amount_cents,
      colors: line.colors.length > 0 ? line.colors : null,
      placement: items[i]!.placement,
      checkout_size: lines.length,
    })),
  );

  let session: { id: string; url: string | null };
  try {
    session = await deps
      .getStripe()
      .checkout.sessions.create(
        buildSessionParams({ lines, email: user.email, config: deps.config, gates, now }),
        { idempotencyKey: `checkout-${orderIds[0]}` },
      );
  } catch {
    // No session reached the customer, so the orders are dropped rather than
    // left pending with no way to pay them (and counting against the cap).
    await store.deleteOrders(orderIds).catch(() => undefined);
    return fail('stripe_error');
  }
  if (!session.url) {
    await store.deleteOrders(orderIds).catch(() => undefined);
    return fail('stripe_error');
  }

  try {
    await store.setCheckoutSession(orderIds, session.id);
  } catch {
    // Without the session id the webhook cannot find these orders, so the URL
    // is withheld: nobody can pay a session the orders do not know about.
    await store.deleteOrders(orderIds).catch(() => undefined);
    return fail('internal_error');
  }

  return { status: 200, body: { url: session.url, order_id: orderIds[0]! } };
}

/** One order as a line of the Stripe page. */
export interface CheckoutLine {
  orderId: string;
  product: CheckoutProduct;
  colors?: readonly OrderColor[];
  price: OrderPrice;
}

export function buildSessionParams(input: {
  /** At least one, all in the same currency. */
  lines: readonly CheckoutLine[];
  email: string | null;
  config: CheckoutConfig;
  gates?: CheckoutGates;
  now: Date;
}): Stripe.Checkout.SessionCreateParams {
  const { lines, email, config, now } = input;
  // The payment is named after its first order.
  const orderId = lines[0]!.orderId;
  const gates = input.gates ?? CHECKOUT_GATES_OFF;
  return {
    mode: 'payment',
    // Cards only (wallets such as Apple Pay are cards): delayed methods would
    // complete the session unpaid and need an async failure path we lack.
    allowed_payment_method_types: ['card'],
    line_items: lines.map(({ product, colors, price }) => {
      const description = colorsLabel(colors);
      return {
        price_data: {
          currency: product.currency,
          unit_amount: price.unit_amount_cents,
          product_data: { name: product.name, ...(description ? { description } : {}) },
        },
        quantity: price.quantity,
      };
    }),
    client_reference_id: orderId,
    // Six ids fit Stripe's 500 character limit on a value.
    metadata:
      lines.length > 1
        ? { order_ids: lines.map((line) => line.orderId).join(',') }
        : { order_id: orderId },
    ...(email ? { customer_email: email } : {}),
    shipping_address_collection: {
      allowed_countries:
        config.shippingCountries as Stripe.Checkout.SessionCreateParams.ShippingAddressCollection.AllowedCountry[],
    },
    success_url: `${config.siteUrl}/checkout/success?order=${orderId}`,
    cancel_url: `${config.siteUrl}/checkout/cancelled?order=${orderId}`,
    expires_at: Math.floor(now.getTime() / 1000) + SESSION_TTL_SECONDS,
    // Each gate adds its key only when on, so all-off params stay identical
    // to the pre-gate shape. The paid total then differs from amount_cents;
    // stripe_checkout_completed (0013) stores amount_total, it never compares.
    // Tax is computed on the shipping address collected above.
    ...(gates.automaticTax ? { automatic_tax: { enabled: true } } : {}),
    ...(gates.shippingRateIds.length > 0
      ? { shipping_options: gates.shippingRateIds.map((id) => ({ shipping_rate: id })) }
      : {}),
    ...(gates.termsConsent ? { consent_collection: { terms_of_service: 'required' } } : {}),
    ...(gates.allowPromotionCodes ? { allow_promotion_codes: true } : {}),
  };
}

// ---------------------------------------------------------------------------
// Production store (SERVICE ROLE client). Thin by rule: every decision is in
// handleCheckout above; these only fetch and write, bounded by the id lists.
// ---------------------------------------------------------------------------

export function supabaseCheckoutStore(client: SupabaseClient): CheckoutStore {
  const check = <T>(result: { data: T; error: unknown }): T => {
    if (result.error) {
      throw result.error;
    }
    return result.data;
  };
  return {
    hasDeletionRequest(userId) {
      return hasDeletionRequest(client, userId);
    },
    async getProduct(id) {
      return check(
        await client
          .from('products')
          .select(
            'id, name, base_price_cents, currency, active, availability, sizing_modes, color_options',
          )
          .eq('id', id)
          .maybeSingle(),
      ) as CheckoutProduct | null;
    },
    async getScans(ids) {
      return (check(
        await client
          .from('scans')
          .select('id, user_id, leg, status, deleted_at')
          .in('id', ids)
          .limit(ids.length),
      ) ?? []) as CheckoutScan[];
    },
    async validatedScanIds(ids) {
      // Measurements are versioned per scan; the bound covers several
      // extraction versions per leg.
      const rows = (check(
        await client
          .from('measurements')
          .select('scan_id')
          .in('scan_id', ids)
          .eq('validated', true)
          .limit(ids.length * 20),
      ) ?? []) as { scan_id: string }[];
      return rows.map((row) => row.scan_id);
    },
    async countPendingSince(userId, sinceIso) {
      const rows = (check(
        await client
          .from('orders')
          .select('id, stripe_checkout_session_id')
          .eq('user_id', userId)
          .eq('status', PENDING)
          .gte('created_at', sinceIso)
          // Enough rows to reach the cap even if every checkout is a full cart.
          .limit(PENDING_CHECKOUT_CAP * MAX_CHECKOUT_ITEMS),
      ) ?? []) as { id: string; stripe_checkout_session_id: string | null }[];
      return new Set(rows.map((row) => row.stripe_checkout_session_id ?? row.id)).size;
    },
    async insertOrders(orders) {
      check(await client.from('orders').insert(orders));
    },
    async setCheckoutSession(orderIds, sessionId) {
      check(
        await client
          .from('orders')
          .update({ stripe_checkout_session_id: sessionId })
          .in('id', orderIds),
      );
    },
    async deleteOrders(orderIds) {
      // Only an unpaid order that never got a session may be removed.
      check(
        await client
          .from('orders')
          .delete()
          .in('id', orderIds)
          .eq('status', PENDING)
          .is('stripe_checkout_session_id', null),
      );
    },
  };
}
