import { encodeGuardDesign, MAX_DESIGN_BYTES, readGuardDesign } from '@forms/shared/guardDesign';
import type { GuardDesign } from '@forms/shared/guardDesign';
import type { SupabaseClient } from '@supabase/supabase-js';

import type { AdminDecision } from './access';
import { isSameOrigin, readCappedBytes } from './product-images';
import { isUuid } from './shop';

/**
 * Saving and removing a product's 3D preview (guard_designs, 0029). The admin's
 * browser turns STL files into a small design document; everything about it is
 * checked again here. Route: app/admin/api/products/[id]/design/route.ts.
 */

export interface GuardDesignRepo {
  productExists(productId: string): Promise<boolean>;
  save(productId: string, design: GuardDesign): Promise<void>;
  /** Removing one that is not there succeeds. */
  remove(productId: string): Promise<void>;
  audit(
    actor: string,
    action: string,
    productId: string,
    detail: Record<string, unknown>,
  ): Promise<void>;
}

export interface GuardDesignRequest {
  action: 'save' | 'remove';
  decision: AdminDecision;
  serviceConfigured: boolean;
  productId: string;
  origin: string | null;
  host: string | null;
  uploadHeader: string | null;
  body: ReadableStream<Uint8Array> | null;
  getRepo(): GuardDesignRepo;
}

export interface GuardDesignResponse {
  status: number;
  body: { ok: true } | { error: string };
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

const refuse = (status: number, error: string): GuardDesignResponse => ({
  status,
  body: { error },
});

export async function handleGuardDesign(req: GuardDesignRequest): Promise<GuardDesignResponse> {
  // Same order as handleImageUpload: anyone short of an aal2 admin gets a 404.
  if (req.decision.kind !== 'allow' && req.decision.kind !== 'fake') {
    return refuse(404, 'Not found.');
  }
  if (!isSameOrigin(req.origin, req.host) || req.uploadHeader !== '1') {
    return refuse(403, 'Refused: cross-site request.');
  }
  if (req.decision.kind === 'fake' || !req.serviceConfigured) {
    return refuse(409, 'Read-only: no service role is configured, so changes cannot be saved.');
  }
  if (!isUuid(req.productId)) {
    return refuse(404, 'Product not found.');
  }
  const productId = req.productId.toLowerCase();
  const actor = req.decision.user.email ?? req.decision.user.id;

  let design: GuardDesign | null = null;
  if (req.action === 'save') {
    const bytes = await readCappedBytes(req.body, MAX_DESIGN_BYTES);
    if (bytes === null) {
      return refuse(413, 'This guard has too much detail for a preview.');
    }
    const meshes = readGuardDesign(parseJson(bytes));
    if (!meshes) {
      return refuse(400, 'This is not a usable 3D preview. Choose the STL files again.');
    }
    // Written again from what was read, so nothing else rides along.
    design = encodeGuardDesign(meshes);
  }

  const repo = req.getRepo();
  try {
    if (!(await repo.productExists(productId))) {
      return refuse(404, 'Product not found.');
    }
    if (design) {
      await repo.save(productId, design);
      await repo.audit(actor, 'product.design.save', productId, {
        parts: design.parts.map((part) => part.id),
        bytes: JSON.stringify(design).length,
      });
    } else {
      await repo.remove(productId);
      await repo.audit(actor, 'product.design.remove', productId, {});
    }
    return { status: 200, body: { ok: true } };
  } catch {
    return refuse(500, 'That did not save. Try again.');
  }
}

export function supabaseGuardDesignRepo(client: SupabaseClient): GuardDesignRepo {
  return {
    async productExists(productId) {
      const { data, error } = await client
        .from('products')
        .select('id')
        .eq('id', productId)
        .maybeSingle();
      if (error) throw error;
      return data !== null;
    },
    async save(productId, design) {
      const { error } = await client
        .from('guard_designs')
        .upsert({ product_id: productId, design, updated_at: new Date().toISOString() });
      if (error) throw error;
    },
    async remove(productId) {
      const { error } = await client.from('guard_designs').delete().eq('product_id', productId);
      if (error) throw error;
    },
    async audit(actor, action, productId, detail) {
      const { error } = await client.from('audit_log').insert({
        actor,
        action,
        subject_table: 'products',
        subject_id: productId,
        detail,
      });
      if (error) throw error;
    },
  };
}
