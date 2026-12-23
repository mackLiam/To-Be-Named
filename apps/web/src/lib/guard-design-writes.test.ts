import { encodeGuardDesign, MAX_DESIGN_BYTES } from '@forms/shared/guardDesign';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import {
  handleGuardDesign,
  supabaseGuardDesignRepo,
  type GuardDesignRepo,
  type GuardDesignRequest,
} from './guard-design-writes';

const PRODUCT = '00000000-0000-4000-8000-0000000000c1';
const DESIGN = encodeGuardDesign([
  {
    id: 'shell',
    name: 'Shell',
    uvh: Float32Array.from([-1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 0.5, 5]),
    indices: Uint16Array.from([0, 1, 2, 0, 3, 1]),
  },
]);

function stream(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

function setup(patch: Partial<GuardDesignRequest> = {}, repoPatch: Partial<GuardDesignRepo> = {}) {
  const repo = {
    productExists: vi.fn(async () => true),
    save: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    audit: vi.fn(async () => undefined),
    ...repoPatch,
  };
  const req: GuardDesignRequest = {
    action: 'save',
    decision: { kind: 'allow', user: { id: 'u1', email: 'admin@x.test' } },
    serviceConfigured: true,
    productId: PRODUCT,
    origin: 'https://zells.com',
    host: 'zells.com',
    uploadHeader: '1',
    body: stream(JSON.stringify(DESIGN)),
    getRepo: () => repo,
    ...patch,
  };
  return { repo, run: () => handleGuardDesign(req) };
}

describe('handleGuardDesign', () => {
  it('saves a valid design, without anything extra in it, and audits', async () => {
    const { repo, run } = setup({ body: stream(JSON.stringify({ ...DESIGN, extra: 'x' })) });
    expect(await run()).toEqual({ status: 200, body: { ok: true } });
    expect(repo.save).toHaveBeenCalledWith(PRODUCT, DESIGN);
    expect(repo.audit).toHaveBeenCalledWith(
      'admin@x.test',
      'product.design.save',
      PRODUCT,
      expect.objectContaining({ parts: ['shell'] }),
    );
  });

  it('removes and audits', async () => {
    const { repo, run } = setup({ action: 'remove', body: null });
    expect((await run()).status).toBe(200);
    expect(repo.remove).toHaveBeenCalledWith(PRODUCT);
    expect(repo.save).not.toHaveBeenCalled();
    expect(vi.mocked(repo.audit).mock.calls).toEqual([
      ['admin@x.test', 'product.design.remove', PRODUCT, {}],
    ]);
  });

  it.each([
    [404, { decision: { kind: 'deny' } }],
    [404, { decision: { kind: 'mfa_verify' } }],
    [403, { origin: 'https://evil.example' }],
    [403, { uploadHeader: null }],
    [409, { decision: { kind: 'fake' } }],
    [409, { serviceConfigured: false }],
    [404, { productId: 'nope' }],
    [400, { body: stream('not json') }],
    [400, { body: stream('{"format":"forms.guard-design","version":1,"parts":[]}') }],
    [413, { body: stream('x'.repeat(MAX_DESIGN_BYTES + 1)) }],
  ] as [number, Partial<GuardDesignRequest>][])(
    'answers %i and writes nothing',
    async (status, patch) => {
      for (const action of ['save', 'remove'] as const) {
        if (action === 'remove' && 'body' in patch) continue;
        const { repo, run } = setup({ ...patch, action });
        expect((await run()).status).toBe(status);
        expect(repo.save).not.toHaveBeenCalled();
        expect(repo.remove).not.toHaveBeenCalled();
      }
    },
  );

  it('reports an unknown product and a failed write', async () => {
    expect((await setup({}, { productExists: async () => false }).run()).status).toBe(404);
    const failing = setup({}, { save: vi.fn().mockRejectedValue(new Error('db')) });
    expect((await failing.run()).status).toBe(500);
    expect(failing.repo.audit).not.toHaveBeenCalled();
  });
});

describe('supabaseGuardDesignRepo', () => {
  it('throws when the database refuses', async () => {
    const error = { code: '23514' };
    const client = {
      from: () => ({
        upsert: async () => ({ error }),
        insert: async () => ({ error }),
        delete: () => ({ eq: async () => ({ error }) }),
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error }) }) }),
      }),
    } as unknown as SupabaseClient;
    const repo = supabaseGuardDesignRepo(client);
    await expect(repo.save(PRODUCT, DESIGN)).rejects.toBe(error);
    await expect(repo.remove(PRODUCT)).rejects.toBe(error);
    await expect(repo.productExists(PRODUCT)).rejects.toBe(error);
    await expect(repo.audit('a', 'b', PRODUCT, {})).rejects.toBe(error);
  });
});
