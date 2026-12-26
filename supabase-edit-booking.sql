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
