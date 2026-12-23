import type { AdminDecision } from '@/lib/access';
import { getAdminDecision } from '@/lib/admin-auth';
import { hasServiceRoleConfig } from '@/lib/env';
import { handleGuardDesign, supabaseGuardDesignRepo } from '@/lib/guard-design-writes';
import { UPLOAD_HEADER } from '@/lib/product-images';
import { createServiceRoleClient } from '@/lib/supabase-admin';

/** A product's 3D preview. Thin adapter over handleGuardDesign, which enforces the
 * admin check, same origin, the size cap and the shape of the document. */
async function handle(
  action: 'save' | 'remove',
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const raw = await getAdminDecision();
  // Collapse every non-granting kind (including the MFA steps) into deny.
  const decision: AdminDecision =
    raw.kind === 'allow' || raw.kind === 'fake' ? raw : { kind: 'deny' };
  const result = await handleGuardDesign({
    action,
    decision,
    serviceConfigured: hasServiceRoleConfig(),
    productId: id,
    origin: request.headers.get('origin'),
    host: request.headers.get('host'),
    uploadHeader: request.headers.get(UPLOAD_HEADER),
    body: request.body,
    getRepo: () => supabaseGuardDesignRepo(createServiceRoleClient()),
  });
  return Response.json(result.body, {
    status: result.status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

type Context = { params: Promise<{ id: string }> };

export const PUT = (request: Request, context: Context) => handle('save', request, context);
export const DELETE = (request: Request, context: Context) => handle('remove', request, context);
