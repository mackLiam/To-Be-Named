import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  listLegModels,
  listMeasurements,
  listScans,
  requestScanDeletion,
  type Scan,
} from '../lib/api';
import {
  deleteErrorMessage,
  groupScanSessions,
  latestLegModels,
  latestMeasurements,
  sessionLegs,
  type ScanSession,
} from '../lib/library';
import { customerLeg, type FittedLeg } from '../lib/guardGeometry';
import type { Measurements } from '@forms/shared';
import { useAsyncList } from './useAsyncList';

export function useScans() {
  return useAsyncList<Scan>(listScans);
}

/** The Library: per-leg rows grouped into left + right sessions, newest first. */
export function useScanSessions() {
  const { data, ...rest } = useScans();
  const sessions = useMemo(() => groupScanSessions(data), [data]);
  return { sessions, ...rest };
}

export interface ScanSessionDetail {
  session: ScanSession | null;
  /** Latest validated values per scan id; a leg without an entry has none yet. */
  measurements: Map<string, Measurements>;
  /** The scanned 3D leg per scan id, unvalidated; many scans have none. */
  models: Map<string, unknown>;
  loading: boolean;
  error: Error | null;
  reload: () => void;
}

/** One session for the detail screen, plus its legs' measurements. */
export function useScanSession(key: string): ScanSessionDetail {
  const { sessions, loading, error, reload } = useScanSessions();
  const session = sessions.find((candidate) => candidate.key === key) ?? null;
  // Keyed on id and status so measurements refetch when a leg turns ready,
  // without refetching on every list reload.
  const legsKey = session
    ? sessionLegs(session)
        .map((scan) => `${scan.id}:${scan.status}`)
        .join(',')
    : '';

  // `key` says which legs the rows are for: until it matches, they are loading.
  const [measured, setMeasured] = useState<{
    key: string;
    rows: Map<string, Measurements>;
    models: Map<string, unknown>;
    error: Error | null;
  }>({ key: '', rows: new Map(), models: new Map(), error: null });

  useEffect(() => {
    if (!legsKey) {
      return;
    }
    let cancelled = false;
    const ids = legsKey.split(',').map((entry) => entry.slice(0, entry.lastIndexOf(':')));
    // Without its 3D model a leg is still drawn from its measurements.
    Promise.all([listMeasurements(ids), listLegModels(ids).catch(() => [])])
      .then(([rows, models]) => {
        if (!cancelled) {
          setMeasured({
            key: legsKey,
            rows: latestMeasurements(rows),
            models: latestLegModels(models),
            error: null,
          });
        }
      })
      .catch((err: Error) => {
        if (!cancelled) {
          setMeasured({ key: legsKey, rows: new Map(), models: new Map(), error: err });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [legsKey]);

  return {
    session,
    measurements: measured.rows,
    models: measured.models,
    loading: loading || (legsKey !== '' && measured.key !== legsKey),
    error: error ?? measured.error,
    reload,
  };
}

/** A session's legs in 3D, those that can be drawn. */
export function useSessionLegs({
  session,
  measurements,
  models,
}: Pick<ScanSessionDetail, 'session' | 'measurements' | 'models'>) {
  const left = session?.left?.id;
  const right = session?.right?.id;
  return useMemo(() => {
    const legs: Partial<Record<'L' | 'R', FittedLeg>> = {};
    const L = left ? customerLeg(models.get(left), measurements.get(left), 'L') : null;
    const R = right ? customerLeg(models.get(right), measurements.get(right), 'R') : null;
    if (L) legs.L = L;
    if (R) legs.R = R;
    return legs;
  }, [left, right, measurements, models]);
}

/** Delete both legs of a session. Resolves true on success; on failure sets a
 * user-facing message (deleteErrorMessage) and resolves false. */
export function useDeleteScanSession(session: ScanSession | null) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = useCallback(async (): Promise<boolean> => {
    if (!session) {
      return false;
    }
    setDeleting(true);
    setError(null);
    try {
      await requestScanDeletion(sessionLegs(session).map((scan) => scan.id));
      return true;
    } catch (err) {
      setError(deleteErrorMessage(err));
      return false;
    } finally {
      setDeleting(false);
    }
  }, [session]);

  return { remove, deleting, error };
}
