-- Behavioral checks for 0028_one_leg_rescan.sql. Run by run_sql_checks.sh.

\set ON_ERROR_STOP 1
\set QUIET 1

create schema checks28;

create function checks28.duplicate(p_sql text, p_label text) returns void
language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when unique_violation then
    return;
  end;
  raise exception 'check failed: % (statement succeeded)', p_label;
end;
$$;

\set owner '28282828-0000-0000-0000-000000000001'
\set pair '28282828-0000-0000-0000-000000000002'
\set failed '28282828-0000-0000-0000-000000000003'
\set redo '28282828-0000-0000-0000-000000000004'

insert into auth.users (id) values (:'owner');
insert into public.scans (id, user_id, leg, pair_id, status) values
  (gen_random_uuid(), :'owner', 'L', :'pair', 'ready'),
  (:'failed', :'owner', 'R', :'pair', 'failed');

select checks28.duplicate(
  format('insert into public.scans (user_id, leg, pair_id, status) values (%L, ''L'', %L, ''uploaded'')', :'owner', :'pair'),
  'a measured leg cannot be scanned twice in one pair');

-- The failed leg can be, once.
insert into public.scans (id, user_id, leg, pair_id, status) values (:'redo', :'owner', 'R', :'pair', 'uploaded');
select checks28.duplicate(
  format('insert into public.scans (user_id, leg, pair_id, status) values (%L, ''R'', %L, ''uploaded'')', :'owner', :'pair'),
  'a rescan in progress holds the leg');
select checks28.duplicate(
  format('update public.scans set status = ''processing'' where id = %L', :'failed'),
  'a replaced failed scan cannot come back');

-- Deleting what the app shows also erases the failed scan it replaced, and
-- nothing outside the pair.
insert into public.scans (user_id, leg, pair_id, status) values (:'owner', 'R', gen_random_uuid(), 'failed');
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', :'owner', true);
select public.request_scan_deletion(array[:'redo']::uuid[]);
commit;
do $$
declare v_gone text;
begin
  select string_agg(leg || ' ' || status, ', ' order by status) into v_gone
    from public.scans
    where user_id = '28282828-0000-0000-0000-000000000001' and deleted_at is not null;
  if v_gone is distinct from 'R uploaded, R failed' and v_gone is distinct from 'R failed, R uploaded' then
    raise exception 'check failed: the scan and the one it replaced are deleted (got %)', v_gone;
  end if;
end;
$$;

-- A deleted leg frees its place.
insert into public.scans (user_id, leg, pair_id, status) values (:'owner', 'R', :'pair', 'uploaded');

-- Later check files count rows across the whole table.
delete from public.scans where user_id = :'owner';
