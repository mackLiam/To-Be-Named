'use client';

import type { StlPart } from '@forms/shared/guardDesignBuild';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';

import { Spinner } from '../../Spinner';
import styles from '../admin.module.css';
import { guessParts, type PartChoice } from '@/lib/guard-design-form';
import { UPLOAD_HEADER } from '@/lib/product-images';

interface Row {
  file: File;
  partId: string;
}

/** STL files to a design, here in the browser: they are far too big to upload. */
async function convert(rows: readonly Row[], choices: readonly PartChoice[]) {
  const [{ buildGuardDesign, GuardDesignError }, { MeshoptSimplifier }] = await Promise.all([
    import('@forms/shared/guardDesignBuild'),
    import('meshoptimizer'),
  ]);
  await MeshoptSimplifier.ready;
  const parts: StlPart[] = await Promise.all(
    rows.map(async ({ file, partId }) => ({
      id: partId,
      name: choices.find(({ id }) => id === partId)?.name ?? partId,
      stl: await file.arrayBuffer(),
    })),
  );
  try {
    return {
      design: buildGuardDesign(
        parts,
        ({ positions, indices }, target) =>
          MeshoptSimplifier.simplify(indices, positions, 3, target * 3, 0.01)[0],
      ),
    };
  } catch (error) {
    if (error instanceof GuardDesignError) return { error: error.message };
    throw error;
  }
}

/** The guard customers see on their own legs. One STL per part, saved as a set. */
export function GuardDesignManager({
  productId,
  saved,
  choices,
}: {
  productId: string;
  /** Names of the parts in the live preview; empty when there is none. */
  saved: string[];
  choices: PartChoice[];
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState<'saving' | 'removing' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  function choose(files: File[]) {
    setNote(null);
    const guessed = guessParts(
      files.map((file) => file.name),
      choices,
    );
    setError(
      guessed
        ? null
        : `This guard has ${choices.length} part${choices.length === 1 ? '' : 's'}. Choose one file for each.`,
    );
    setRows(guessed ? files.map((file, i) => ({ file, partId: guessed[i]! })) : []);
  }

  async function send(method: 'PUT' | 'DELETE', body?: string): Promise<string | null> {
    const response = await fetch(`/admin/api/products/${productId}/design`, {
      method,
      body,
      headers: { 'content-type': 'application/json', [UPLOAD_HEADER]: '1' },
    });
    if (response.ok) return null;
    const answer = (await response.json().catch(() => ({}))) as { error?: string };
    return answer.error ?? `That did not save (error ${response.status}). Try again.`;
  }

  async function run(kind: 'saving' | 'removing', work: () => Promise<string | null>) {
    setBusy(kind);
    setError(null);
    setNote(null);
    try {
      const problem = await work();
      setError(problem);
      if (problem) return;
      setRows([]);
      setConfirming(false);
      if (fileRef.current) fileRef.current.value = '';
      setNote(
        kind === 'saving'
          ? 'Saved. Customers can now see this guard on their legs.'
          : 'Removed. Customers no longer see this guard on their legs.',
      );
      router.refresh();
    } catch {
      setError('That did not work. Check your connection and try again.');
    } finally {
      setBusy(null);
    }
  }

  const save = () =>
    run('saving', async () => {
      const result = await convert(rows, choices);
      return 'design' in result ? send('PUT', JSON.stringify(result.design)) : result.error;
    });

  const twice = new Set(rows.map((row) => row.partId)).size < rows.length;
  return (
    <div id="preview" className={styles.form} aria-busy={busy !== null}>
      {saved.length === 0 ? (
        <p className={styles.actionNote}>No 3D preview yet. Choose one STL file for each part.</p>
      ) : (
        <div className={styles.photoActions}>
          <span className={styles.photoMeta}>Live now: {saved.join(', ')}</span>
          {confirming ? (
            <>
              <button
                type="button"
                className={styles.secondaryBtn}
                disabled={busy !== null}
                onClick={() => run('removing', () => send('DELETE'))}
              >
                Confirm remove
              </button>
              <button
                type="button"
                className={styles.secondaryBtn}
                disabled={busy !== null}
                onClick={() => setConfirming(false)}
              >
                Keep
              </button>
            </>
          ) : (
            <button
              type="button"
              className={styles.secondaryBtn}
              disabled={busy !== null}
              onClick={() => setConfirming(true)}
            >
              Remove 3D preview
            </button>
          )}
        </div>
      )}

      <label className={styles.field}>
        <span className={styles.fieldLabel}>
          {saved.length === 0 ? 'STL files' : 'New STL files'}
        </span>
        <input
          ref={fileRef}
          className={styles.input}
          type="file"
          accept=".stl"
          multiple
          disabled={busy !== null}
          onChange={(event) => choose(Array.from(event.target.files ?? []))}
          aria-describedby="design-hint"
        />
        <span className={styles.fieldHint} id="design-hint">
          One left guard, exported from Onshape as binary STL in millimeters, one file for each
          part. Choose all parts together; they replace the live preview. Part names come from Parts
          and colors above, so save those first.
        </span>
      </label>

      {rows.map((row, i) => (
        <label key={row.file.name} className={styles.field}>
          <span className={styles.fieldLabel}>{row.file.name}</span>
          <select
            className={styles.input}
            value={row.partId}
            disabled={busy !== null}
            onChange={(event) =>
              setRows((all) =>
                all.map((other, j) => (j === i ? { ...other, partId: event.target.value } : other)),
              )
            }
          >
            {choices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
              </option>
            ))}
          </select>
        </label>
      ))}

      {twice ? (
        <p className={styles.formError} role="alert">
          Two files have the same part. Give each its own.
        </p>
      ) : null}
      {error ? (
        <p className={styles.formError} role="alert">
          {error}
        </p>
      ) : null}
      <p className={styles.actionNote} role="status">
        {busy === 'saving' ? 'Getting the guard ready. This can take a minute.' : note}
      </p>
      <div>
        <button
          type="button"
          className={styles.primaryBtn}
          disabled={rows.length === 0 || twice || busy !== null}
          aria-busy={busy === 'saving'}
          onClick={save}
        >
          {busy === 'saving' ? <Spinner /> : null}
          Save 3D preview
        </button>
      </div>
    </div>
  );
}
