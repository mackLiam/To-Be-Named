import type { ImageSourcePropType } from 'react-native';

import { BRAND_NAME } from '@forms/shared/brand';
import type { Measurements, OrderStatus } from '@forms/shared';
import { orderColors, toColorOptions, type ColorPart, type OrderColor } from '@forms/shared/colors';
import { readGuardDesign, type DesignMesh } from '@forms/shared/guardDesign';

import artMvp1 from '../../assets/products/guard-mvp-1.png';
import artShellAndLiner from '../../assets/products/guard-shell-and-liner.png';
import artDrop from '../../assets/products/guard-drop.png';
import artOval from '../../assets/products/guard-oval.png';
import artRidge from '../../assets/products/guard-ridge.png';
import artShield from '../../assets/products/guard-shield.png';
import artVented from '../../assets/products/guard-vented.png';
import artZoned from '../../assets/products/guard-zoned.png';

import {
  SLICE_DIMS,
  SLICES,
  sliceKey,
  toFailedStep,
  type LegModelRow,
  type MeasurementRow,
  type Scan,
} from './library';
import { isPurchasable, mainImage, type Availability, type ProductImageRow } from './catalog';
import { getSupabaseClient, hasSupabaseConfig } from './supabase';

export type { Scan } from './library';

/**
 * Data-layer stubs for the product surface (scans, orders, products). Phase
 * 0/1: no backend schema is final yet, so every function is safe to call with
 * zero configuration - with no Supabase env vars it returns the demo rows
 * below rather than throwing. Once
 * Supabase tables exist (docs/DESIGN.md section 8), the real query replaces
 * the stub inside each function; call sites (hooks in src/hooks/) do not
 * change.
 */

const USE_FAKE_DATA = !hasSupabaseConfig();

/** Library page size. The tab shows recent history, not an archive; raise or
 * paginate when someone actually has this many scans. */
export const SCAN_LIST_LIMIT = 100;

export interface Order {
  id: string;
  /** Null once the product is gone from the catalog. */
  productId: string | null;
  productName: string;
  status: OrderStatus;
  /** Null until checkout sets the charged amount. */
  totalCents: number | null;
  currency: string;
  /** Set by the admin panel when the order ships. */
  trackingCarrier: string | null;
  trackingNumber: string | null;
  /** What was picked at checkout; empty for an order with no colors. */
  colors: readonly OrderColor[];
  createdAt: string;
}

export interface Product {
  id: string;
  name: string;
  description: string;
  priceCents: number;
  /** ISO 4217, lower case as Stripe stores it (products.currency). */
  currency: string;
  // Absent for real rows until the products table carries imagery; screens
  // must render without it. Typed as a source, not a URL, so a bundled asset
  // and a future remote { uri } row both fit the one field.
  image?: ImageSourcePropType;
  /** Alt text for image (catalog alt text, else the product name). */
  imageAlt?: string;
  /** The image has a transparent background: fit it whole, never crop it. */
  cutout?: boolean;
  /** products.availability (0022). Only 'available' and 'coming_soon' reach the app. */
  availability: Availability;
  /** isPurchasable(): the client-side mirror of the server refusal. */
  purchasable: boolean;
  /** Parts and the colors each comes in, set in the admin. Empty: no choice. */
  colorOptions: readonly ColorPart[];
  /** Its real shape is on file (guard_designs), so it can be tried on a leg. */
  drawable: boolean;
}

/** Pictures of our own guards (assets/products/render-guards.py) by product slug,
 * for a product with no uploaded photo yet. A picture belongs to exactly the
 * guard it shows: it tells a buyer what arrives. */
const BUNDLED_ART: Record<string, Pick<Product, 'image' | 'imageAlt' | 'cutout'>> = {
  'custom-guard': { image: artMvp1, imageAlt: 'Smooth yellow shin guard', cutout: true },
  oval: { image: artOval, imageAlt: 'White oval shin guard over black foam', cutout: true },
  ridge: {
    image: artRidge,
    imageAlt: 'Red oval shin guard with a raised spine, over black foam',
    cutout: true,
  },
  drop: {
    image: artDrop,
    imageAlt: 'Blue shin guard, slim at the ankle with a raised oval, over grey foam',
    cutout: true,
  },
  vented: { image: artVented, imageAlt: 'Blue shin guard with two rows of holes', cutout: true },
  zoned: { image: artZoned, imageAlt: 'Green shin guard with raised ribs', cutout: true },
  'shell-and-liner': { image: artShellAndLiner, imageAlt: 'Black shin guard', cutout: true },
  shield: {
    image: artShield,
    imageAlt: 'Shin guard with a white shield set in a black base',
    cutout: true,
  },
};

const HEX = {
  Yellow: '#edd27a',
  White: '#f5f4f2',
  Black: '#2b2725',
  Blue: '#2c5fa8',
  Green: '#2f7d4f',
  Red: '#b0362c',
  Grey: '#a8a39d',
} as const;

/** Placeholder colors for sample mode, not a real material range. The first one
 * is the color in the picture. */
function demoPart(id: string, name: string, colorNames: readonly (keyof typeof HEX)[]): ColorPart {
  return {
    id,
    name,
    colors: colorNames.map((color) => ({
      id: color.toLowerCase(),
      name: color,
      hex: HEX[color],
    })),
  };
}

function demoProduct(
  slug: string,
  name: string,
  description: string,
  colorOptions: ColorPart[],
  availability: Product['availability'] = 'coming_soon',
): Product {
  return {
    id: `demo-${slug}`,
    name,
    description,
    priceCents: 8900,
    currency: 'usd',
    ...BUNDLED_ART[slug],
    availability,
    purchasable: availability === 'available',
    colorOptions,
    drawable: true,
  };
}

/**
 * Demo rows for USE_FAKE_DATA mode, so every list screen renders populated in
 * a zero-backend dev build. Prices and the guard name mirror
 * supabase/seed.sql; ids are fixed strings, not uuids, because nothing here
 * is ever written back. Real rows replace these the moment
 * EXPO_PUBLIC_SUPABASE_* are set.
 */
const DEMO_PRODUCTS: Product[] = [
  demoProduct(
    'custom-guard',
    `${BRAND_NAME} Custom Shin Guard`,
    'One smooth hard shell, printed to your scan.',
    [demoPart('shell', 'Shell', ['Yellow', 'White', 'Black', 'Blue', 'Green'])],
    'available',
  ),
  demoProduct('oval', 'Oval', 'A smooth round shell over thin foam, thickest on the shin bone.', [
    demoPart('shell', 'Shell', ['White', 'Yellow', 'Black', 'Red', 'Blue', 'Green']),
    demoPart('foam', 'Foam', ['Black', 'Grey', 'Red']),
  ]),
  demoProduct('ridge', 'Ridge', 'Round, with a raised spine down the shin bone. Foam behind.', [
    demoPart('shell', 'Shell', ['Red', 'White', 'Black', 'Blue', 'Yellow']),
    demoPart('foam', 'Foam', ['Black', 'Grey']),
  ]),
  demoProduct('drop', 'Drop', 'Full at the calf, slim at the ankle. Foam behind.', [
    demoPart('shell', 'Shell', ['Blue', 'White', 'Black', 'Green', 'Red']),
    demoPart('foam', 'Foam', ['Grey', 'Black']),
  ]),
  demoProduct('vented', 'Vented', 'One flexible piece with two rows of holes.', [
    demoPart('body', 'Guard', ['Blue', 'Black', 'White', 'Red']),
  ]),
  demoProduct('zoned', 'Zoned', 'One flexible piece, thicker along the shin and ribs.', [
    demoPart('body', 'Guard', ['Green', 'Black', 'White', 'Blue']),
  ]),
  demoProduct('shell-and-liner', 'Shell and Liner', 'A thin hard shell over a soft liner.', [
    demoPart('shell', 'Shell', ['Black', 'White', 'Yellow', 'Blue']),
    demoPart('liner', 'Liner', ['Red', 'Black', 'Grey']),
  ]),
  demoProduct('shield', 'Shield', 'A hard center shield set into a soft base.', [
    demoPart('shield', 'Shield', ['White', 'Yellow', 'Red', 'Blue']),
    demoPart('base', 'Base', ['Black', 'Grey', 'Green']),
  ]),
];

// Sessions covering every state the Library renders: a finished pair, a pair
// still measuring, a pair where one leg failed, and an unpaired single leg.
const DEMO_SCANS: Scan[] = [
  demoScan('demo-scan-1', 'demo-pair-1', 'L', 'ready', '2026-08-28T17:04:00.000Z'),
  demoScan('demo-scan-2', 'demo-pair-1', 'R', 'ready', '2026-08-28T17:12:00.000Z'),
  demoScan('demo-scan-3', 'demo-pair-2', 'L', 'ready', '2026-09-27T10:20:00.000Z'),
  demoScan('demo-scan-4', 'demo-pair-2', 'R', 'processing', '2026-09-27T10:29:00.000Z'),
  {
    ...demoScan('demo-scan-5', 'demo-pair-3', 'L', 'failed', '2026-08-21T09:41:00.000Z'),
    failedStep: 'measuring',
  },
  demoScan('demo-scan-6', 'demo-pair-3', 'R', 'ready', '2026-08-21T09:50:00.000Z'),
  demoScan('demo-scan-7', null, 'R', 'ready', '2026-07-30T16:15:00.000Z'),
];

function demoScan(
  id: string,
  pairId: string | null,
  leg: Scan['leg'],
  status: Scan['status'],
  createdAt: string,
): Scan {
  return { id, pairId, leg, status, createdAt, failedStep: null };
}

/** Plausible values inside the schema's ranges (validated in api.test.ts):
 * the leg narrows toward the ankle, so S1 is the smallest slice. */
function demoMeasurements(legLength: number, ankleWidth: number): Measurements {
  const values = { Leg_Length: legLength } as Measurements;
  SLICES.forEach((slice, i) => {
    const width = ankleWidth + i * 14;
    SLICE_DIMS.forEach((dim, j) => {
      values[sliceKey(slice, dim)] = Math.round((width + j * 3) * 10) / 10;
    });
  });
  return values;
}

const DEMO_MEASUREMENTS: MeasurementRow[] = [
  {
    scanId: 'demo-scan-1',
    values: demoMeasurements(392, 61),
    createdAt: '2026-08-28T17:30:00.000Z',
  },
  {
    scanId: 'demo-scan-2',
    values: demoMeasurements(394, 63),
    createdAt: '2026-08-28T17:38:00.000Z',
  },
  {
    scanId: 'demo-scan-3',
    values: demoMeasurements(401, 62),
    createdAt: '2026-09-27T10:45:00.000Z',
  },
  {
    scanId: 'demo-scan-6',
    values: demoMeasurements(389, 60),
    createdAt: '2026-08-21T10:05:00.000Z',
  },
  {
    scanId: 'demo-scan-7',
    values: demoMeasurements(386, 59),
    createdAt: '2026-07-30T16:30:00.000Z',
  },
];

const DEMO_ORDERS: Order[] = [
  {
    id: 'demo-order-1',
    productId: DEMO_PRODUCTS[0]!.id,
    productName: `${BRAND_NAME} Custom Shin Guard`,
    status: 'in_production',
    // A pair: two guards at the per-guard price.
    totalCents: 17800,
    currency: 'usd',
    trackingCarrier: null,
    trackingNumber: null,
    colors: orderColors(DEMO_PRODUCTS[0]!.colorOptions, { shell: 'blue' }) ?? [],
    createdAt: '2026-08-29T10:02:00.000Z',
  },
  {
    id: 'demo-order-2',
    productId: DEMO_PRODUCTS[0]!.id,
    productName: `${BRAND_NAME} Custom Shin Guard`,
    status: 'delivered',
    totalCents: 8900,
    currency: 'usd',
    trackingCarrier: 'UPS',
    trackingNumber: '1Z999AA10123456784',
    colors: [],
    createdAt: '2026-07-14T15:37:00.000Z',
  },
];

export async function listScans(): Promise<Scan[]> {
  if (USE_FAKE_DATA) {
    return DEMO_SCANS.filter((scan) => !demoDeleted.has(scan.id));
  }
  const { data, error } = await getSupabaseClient()
    .from('scans')
    .select('id, leg, status, pair_id, created_at, failed_step')
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(SCAN_LIST_LIMIT);
  if (error) {
    throw error;
  }
  return (data ?? []).map((row) => ({
    id: row.id,
    leg: row.leg,
    status: row.status,
    pairId: row.pair_id,
    createdAt: row.created_at,
    failedStep: toFailedStep(row.failed_step),
  }));
}

/** Validated measurement rows for the given scans (both legs of one session).
 * RLS "measurements: select own via scan" scopes this to the user's own scans;
 * unvalidated rows are filtered server-side so they never reach the device. */
export async function listMeasurements(scanIds: readonly string[]): Promise<MeasurementRow[]> {
  if (scanIds.length === 0) {
    return [];
  }
  if (USE_FAKE_DATA) {
    return DEMO_MEASUREMENTS.filter((row) => scanIds.includes(row.scanId));
  }
  const { data, error } = await getSupabaseClient()
    .from('measurements')
    .select('scan_id, values, created_at')
    .in('scan_id', scanIds)
    .eq('validated', true)
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) {
    throw error;
  }
  return (data ?? []).map((row) => ({
    scanId: row.scan_id,
    values: row.values,
    createdAt: row.created_at,
  }));
}

/** The 3D legs drawn from the scans themselves (forms.leg-model v1, 0019). Not
 * every scan has one: typed-in measurements and older scans do not. Unchecked
 * here; legFromModel validates before anything is drawn. */
export async function listLegModels(scanIds: readonly string[]): Promise<LegModelRow[]> {
  if (scanIds.length === 0 || USE_FAKE_DATA) {
    return [];
  }
  const { data, error } = await getSupabaseClient()
    .from('leg_models')
    .select('scan_id, model, created_at')
    .in('scan_id', scanIds)
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) {
    throw error;
  }
  return (data ?? []).map((row) => ({
    scanId: row.scan_id,
    model: row.model,
    createdAt: row.created_at,
  }));
}

/** Same cap as the library: recent history, not an archive. */
export const ORDER_LIST_LIMIT = 50;

// Row shapes as PostgREST returns them for the selects below; columns match
// supabase/migrations 0001 + 0009. orders has no name or currency of its own,
// both come from the products join.
export interface OrderQueryRow {
  id: string;
  status: OrderStatus;
  amount_cents: number | null;
  tracking_carrier: string | null;
  tracking_number: string | null;
  colors: OrderColor[] | null;
  created_at: string;
  products: { id: string; name: string; currency: string } | null;
}

export interface ProductQueryRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  base_price_cents: number;
  currency: string;
  image_url: string | null;
  availability: string;
  display_order: number;
  sizing_modes: string[];
  color_options: unknown;
  product_images?: ProductImageRow[] | null;
  guard_designs?: { product_id: string } | null;
}

export function toOrder(row: OrderQueryRow): Order {
  return {
    id: row.id,
    productId: row.products?.id ?? null,
    productName: row.products?.name ?? 'Shin guard',
    status: row.status,
    totalCents: row.amount_cents,
    currency: row.products?.currency ?? 'usd',
    trackingCarrier: row.tracking_carrier,
    trackingNumber: row.tracking_number,
    colors: row.colors ?? [],
    createdAt: row.created_at,
  };
}

export function toProduct(row: ProductQueryRow): Product {
  const image = mainImage(row, process.env.EXPO_PUBLIC_SUPABASE_URL);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    priceCents: row.base_price_cents,
    currency: row.currency,
    availability: row.availability === 'available' ? 'available' : 'coming_soon',
    purchasable: isPurchasable(row),
    colorOptions: toColorOptions(row.color_options),
    drawable: Boolean(row.guard_designs),
    ...(image ? { image: { uri: image.uri }, imageAlt: image.alt } : BUNDLED_ART[row.slug]),
  };
}

/** Demo-mode deletions, so the delete flow is clickable with no backend.
 * Lives only as long as the JS session, like everything else in fake mode. */
const demoDeleted = new Set<string>();

/**
 * Delete one session (both legs). The RPC (supabase/migrations/0011) checks
 * ownership, refuses scans on an order and hides them at once; the purge
 * worker erases the files afterwards. Throws the PostgREST error as is, so
 * deleteErrorMessage can branch on its SQLSTATE code.
 */
export async function requestScanDeletion(scanIds: readonly string[]): Promise<void> {
  if (USE_FAKE_DATA) {
    scanIds.forEach((id) => demoDeleted.add(id));
    return;
  }
  const { error } = await getSupabaseClient().rpc('request_scan_deletion', {
    p_scan_ids: scanIds,
  });
  if (error) {
    throw error;
  }
}

export async function listOrders(): Promise<Order[]> {
  if (USE_FAKE_DATA) {
    return DEMO_ORDERS;
  }
  const { data, error } = await getSupabaseClient()
    .from('orders')
    .select(
      'id, status, amount_cents, tracking_carrier, tracking_number, colors, created_at, products(id, name, currency)',
    )
    .order('created_at', { ascending: false })
    .limit(ORDER_LIST_LIMIT);
  if (error) {
    throw error;
  }
  return ((data ?? []) as unknown as OrderQueryRow[]).map(toOrder);
}

/** Shop-visible products (RLS hides paused), in display_order then name. */
export async function listProducts(): Promise<Product[]> {
  if (USE_FAKE_DATA) {
    return DEMO_PRODUCTS;
  }
  const { data, error } = await getSupabaseClient()
    .from('products')
    .select(
      'id, slug, name, description, base_price_cents, currency, image_url, availability, display_order, sizing_modes, color_options, product_images(storage_path, alt_text, is_main), guard_designs(product_id)',
    )
    .eq('active', true)
    .order('display_order')
    .order('name')
    .limit(50);
  if (error) {
    throw error;
  }
  // guard_designs is one row per product, which the untyped client reads as a list.
  return ((data ?? []) as unknown as ProductQueryRow[]).map(toProduct);
}

const DEMO_DESIGNS: Record<string, () => Promise<{ default: unknown }>> = {
  'demo-custom-guard': () => import('@forms/shared/guard-designs/mvp-1.json'),
  'demo-oval': () => import('@forms/shared/guard-designs/oval.json'),
  'demo-ridge': () => import('@forms/shared/guard-designs/ridge.json'),
  'demo-drop': () => import('@forms/shared/guard-designs/drop.json'),
  'demo-vented': () => import('@forms/shared/guard-designs/vented.json'),
  'demo-zoned': () => import('@forms/shared/guard-designs/zoned.json'),
  'demo-shell-and-liner': () => import('@forms/shared/guard-designs/shell-and-liner.json'),
  'demo-shield': () => import('@forms/shared/guard-designs/shield.json'),
};

/** The guard's real shape, for the 3D view. Throws when there is none to draw. */
export async function getGuardDesign(productId: string): Promise<DesignMesh[]> {
  let stored: unknown;
  if (USE_FAKE_DATA) {
    stored = (await DEMO_DESIGNS[productId]?.())?.default;
  } else {
    const { data, error } = await getSupabaseClient()
      .from('guard_designs')
      .select('design')
      .eq('product_id', productId)
      .maybeSingle();
    if (error) {
      throw error;
    }
    stored = data?.design;
  }
  const design = readGuardDesign(stored);
  if (!design) {
    throw new Error('This guard has no usable 3D design.');
  }
  return design;
}
