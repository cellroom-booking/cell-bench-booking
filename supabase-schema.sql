create extension if not exists btree_gist with schema extensions;
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.bookings (
  id uuid primary key default extensions.gen_random_uuid(),
  bench_id text not null check (
    bench_id in (
      'west-1-inside',
      'west-1-outside',
      'west-2-inside',
      'west-2-outside',
      'east-window',
      'east-wall'
    )
  ),
  booking_date date not null,
  start_time time not null,
  end_time time not null,
  person text not null check (char_length(trim(person)) between 1 and 40),
  created_at timestamptz not null default now(),
  check (end_time > start_time)
);

do $$
declare
  constraint_record record;
begin
  for constraint_record in
    select conname, pg_get_constraintdef(oid) as definition
    from pg_constraint
    where conrelid = 'public.bookings'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%start_time%'
      and pg_get_constraintdef(oid) ilike '%end_time%'
      and (
        pg_get_constraintdef(oid) ilike '%07:00%'
        or pg_get_constraintdef(oid) ilike '%23:00%'
      )
  loop
    execute format('alter table public.bookings drop constraint %I', constraint_record.conname);
  end loop;
end $$;

alter table public.bookings
  drop constraint if exists no_booking_overlap;

alter table public.bookings
  add constraint no_booking_overlap
  exclude using gist (
    bench_id with =,
    booking_date with =,
    tsrange(
      (booking_date + start_time)::timestamp,
      (booking_date + end_time)::timestamp,
      '[)'
    ) with &&
  );

alter table public.bookings enable row level security;

drop policy if exists "bookings_select_public" on public.bookings;
drop policy if exists "bookings_insert_public" on public.bookings;
drop policy if exists "bookings_delete_public" on public.bookings;

create policy "bookings_select_public"
  on public.bookings for select
  using (true);

create policy "bookings_insert_public"
  on public.bookings for insert
  with check (true);

create policy "bookings_delete_public"
  on public.bookings for delete
  using (true);

grant usage on schema public to anon, authenticated;
grant select, insert, delete on public.bookings to anon, authenticated;

do $$
begin
  begin
    alter publication supabase_realtime add table public.bookings;
  exception
    when duplicate_object then null;
  end;
end $$;

-- 只开放改时段的函数，不为客户端添加整表 UPDATE 权限。
begin;

create or replace function public.edit_booking_time(
  p_id uuid, p_old_start time, p_old_end time,
  p_start time, p_end time, p_finish_now boolean default false
)
returns setof public.bookings
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_date date;
  v_now timestamp;
begin
  -- 先锁定仍与编辑窗口一致的记录，再按北京时间判断是否可修改。
  select b.booking_date into v_date
  from public.bookings b
  where b.id = p_id and b.start_time = p_old_start and b.end_time = p_old_end
  for update;

  v_now := date_trunc('minute', clock_timestamp() at time zone 'Asia/Shanghai');
  if not found or v_date + p_old_end <= v_now then
    return;
  end if;

  if v_date + p_old_start <= v_now then
    if p_start is distinct from p_old_start then
      raise exception '预约已开始，只能修改结束时间。';
    end if;
    if p_finish_now then
      p_end := v_now::time;
      if p_end <= p_start then
        raise exception '预约刚开始，请满 1 分钟后再结束。';
      end if;
    end if;
  else
    if p_finish_now then
      raise exception '预约尚未开始，不能现在结束。';
    end if;
    if v_date + p_start < v_now then
      raise exception '开始时间不能早于当前北京时间。';
    end if;
    if p_end - p_start < interval '30 minutes' then
      raise exception '未开始的预约至少需要 30 分钟。';
    end if;
  end if;

  if p_start is null or p_end is null or p_end <= p_start
     or extract(second from p_start) <> 0 or extract(second from p_end) <> 0 then
    raise exception '请按分钟填写同一天的起止时间，结束时间须晚于开始时间。';
  end if;

  return query
    update public.bookings set start_time = p_start, end_time = p_end
    where id = p_id
    returning *;
end;
$$;

revoke execute on function public.edit_booking_time(uuid, time, time, time, time, boolean) from public;
grant execute on function public.edit_booking_time(uuid, time, time, time, time, boolean) to anon, authenticated;
notify pgrst, 'reload schema';

commit;
