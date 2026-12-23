-- One-leg rescan: a failed or deleted scan no longer holds its leg's place in
-- the pair, so "Scan again" can add just that leg to the same pair. At most one
-- live scan per leg still holds. The failed row stays as history and is erased
-- with the pair. Retrying a failed scan that has since been replaced is refused
-- with a unique_violation, which the admin sees.
create unique index scans_pair_leg_live_uq on public.scans(pair_id, leg)
  where pair_id is not null and status <> 'failed' and deleted_at is null;

drop index public.scans_pair_leg_uq;

-- request_scan_deletion (0015) plus the replaced scans; otherwise unchanged.
create or replace function public.request_scan_deletion(p_scan_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = 'insufficient_privilege';
  end if;

  if p_scan_ids is null or cardinality(p_scan_ids) not between 1 and 2 then
    raise exception 'expected 1 or 2 scan ids' using errcode = 'invalid_parameter_value';
  end if;

  -- The failed scans these took the place of are body data too, and the app
  -- does not show them, so they go along. Every check below covers them.
  select array_agg(s.id) into v_ids
    from public.scans s
    where s.id = any(p_scan_ids)
      or (s.status = 'failed' and s.user_id = auth.uid() and exists (
        select 1 from public.scans asked
        where asked.id = any(p_scan_ids)
          and asked.pair_id = s.pair_id and asked.leg = s.leg));

  perform 1 from public.scans where id = any(v_ids) for update;

  if exists (
    select 1 from public.scans
    where id = any(v_ids) and user_id is distinct from auth.uid()
  ) then
    raise exception 'not authorized to delete these scans' using errcode = 'insufficient_privilege';
  end if;

  -- Lock the referencing orders too, so a late payment webhook cannot turn
  -- a dead order live between this check and the stamp.
  perform 1 from public.orders
    where scan_id_left = any(v_ids) or scan_id_right = any(v_ids)
    for update;

  if exists (
    select 1 from public.orders
    where (scan_id_left = any(v_ids) or scan_id_right = any(v_ids))
      and public.order_is_live(status, paid_at)
  ) then
    raise exception 'scan is on an order' using errcode = 'check_violation';
  end if;

  update public.scans
    set deleted_at = now()
    where id = any(v_ids)
      and user_id = auth.uid()
      and deleted_at is null;

  perform public.fail_pipeline_job(pj.id, '{"reason": "scan_deleted"}'::jsonb, false)
    from public.pipeline_jobs pj
    where pj.scan_id = any(v_ids) and pj.status = 'pending';
end;
$$;

comment on function public.request_scan_deletion(uuid[]) is
  'Owner-only: mark 1-2 scans (one session) and the failed scans they replaced (0028) for deletion. Refuses scans on a live order (0015: a cancelled never-paid order does not block). Idempotent.';
