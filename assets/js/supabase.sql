-- WindMonitor: jalankan seluruh file ini di Supabase > SQL Editor
-- Syarat: kolom recorded_at bertipe timestamptz

alter table public.wind_measurements alter column recorded_at set default now();

create index if not exists idx_wind_recorded_at
  on public.wind_measurements (recorded_at desc, id desc);

-- KEAMANAN (RLS): publik boleh membaca, insert dibatasi
alter table public.wind_measurements enable row level security;
grant select, insert on public.wind_measurements to anon;

drop policy if exists "wind_baca" on public.wind_measurements;
create policy "wind_baca" on public.wind_measurements
  for select to anon using (true);

drop policy if exists "wind_tambah" on public.wind_measurements;
create policy "wind_tambah" on public.wind_measurements
  for insert to anon
  with check (device_id = 'ESP32-001' and wind_speed >= 0 and wind_speed <= 60);

-- DASHBOARD: ringkasan HARI INI (WIB). p_bucket = panjang interval grafik (menit)
create or replace function public.get_dashboard_summary(p_bucket int default 10)
returns json language sql stable as $$
  with today as (
    select id, wind_speed::float8 as speed, recorded_at
    from public.wind_measurements
    where recorded_at >= date_trunc('day', now() at time zone 'Asia/Jakarta') at time zone 'Asia/Jakarta'
  ),
  series as (
    select to_timestamp(floor(extract(epoch from recorded_at) / (greatest(p_bucket, 1) * 60))
             * (greatest(p_bucket, 1) * 60)) as t,
           avg(speed) as average
    from today group by 1
  )
  select json_build_object(
    'current', (select speed from today order by recorded_at desc, id desc limit 1),
    'average', (select avg(speed) from today),
    'maximum', (select max(speed) from today),
    'minimum', (select min(speed) from today),
    'series', coalesce((select json_agg(json_build_object(
                 'label', to_char(t at time zone 'Asia/Jakarta', 'HH24:MI'),
                 'average', average) order by t) from series), '[]'::json)
  );
$$;

drop function if exists public.get_analytics_summary(text);

-- ANALYTICS: filter per periode (WIB).
-- p_period = 'hour'  (1 hari, p_ref = 'YYYY-MM-DD')
--          | 'day'   (1 bulan, p_ref = 'YYYY-MM')
--          | 'month' (1 tahun, p_ref = 'YYYY')
create or replace function public.get_analytics_summary(
  p_period text default 'day',
  p_ref text default null
)
returns json language sql stable as $$
  with params as (
    select
      case
        when p_period in ('hour', 'day', 'month') then p_period
        else 'day'
      end as mode,
      coalesce(nullif(trim(p_ref), ''), '') as raw_ref,
      (now() at time zone 'Asia/Jakarta') as now_wib
  ),
  bounds as (
    select
      mode,
      case
        when mode = 'hour' then
          to_date(
            case when raw_ref ~ '^\d{4}-\d{2}-\d{2}$' then raw_ref else to_char(now_wib, 'YYYY-MM-DD') end,
            'YYYY-MM-DD'
          )::timestamp at time zone 'Asia/Jakarta'
        when mode = 'month' then
          to_date(
            (case when raw_ref ~ '^\d{4}$' then raw_ref else to_char(now_wib, 'YYYY') end) || '-01-01',
            'YYYY-MM-DD'
          )::timestamp at time zone 'Asia/Jakarta'
        else
          to_date(
            (case when raw_ref ~ '^\d{4}-\d{2}$' then raw_ref else to_char(now_wib, 'YYYY-MM') end) || '-01',
            'YYYY-MM-DD'
          )::timestamp at time zone 'Asia/Jakarta'
      end as start_at
    from params
  ),
  period_range as (
    select
      mode,
      start_at,
      case
        when mode = 'hour' then ((start_at at time zone 'Asia/Jakarta') + interval '1 day') at time zone 'Asia/Jakarta'
        when mode = 'month' then ((start_at at time zone 'Asia/Jakarta') + interval '1 year') at time zone 'Asia/Jakarta'
        else ((start_at at time zone 'Asia/Jakarta') + interval '1 month') at time zone 'Asia/Jakarta'
      end as end_at
    from bounds
  ),
  filtered as (
    select
      wm.wind_speed::float8 as speed,
      wm.recorded_at,
      pr.mode
    from public.wind_measurements wm
    cross join period_range pr
    where wm.recorded_at >= pr.start_at
      and wm.recorded_at < pr.end_at
  ),
  series as (
    select
      case
        when mode = 'hour' then to_char(recorded_at at time zone 'Asia/Jakarta', 'HH24') || ':00'
        when mode = 'month' then to_char(recorded_at at time zone 'Asia/Jakarta', 'YYYY-MM')
        else to_char(recorded_at at time zone 'Asia/Jakarta', 'YYYY-MM-DD')
      end as label,
      avg(speed) as average
    from filtered
    group by 1
  )
  select json_build_object(
    'total', (select count(*) from filtered),
    'average', (select avg(speed) from filtered),
    'maximum', (select max(speed) from filtered),
    'minimum', (select min(speed) from filtered),
    'series', coalesce((
      select json_agg(json_build_object('label', label, 'average', average) order by label)
      from series
    ), '[]'::json)
  );
$$;

grant execute on function public.get_dashboard_summary(int) to anon;
grant execute on function public.get_analytics_summary(text, text) to anon;

-- Perbarui schema cache PostgREST agar perubahan fungsi langsung terbaca
notify pgrst, 'reload schema';

-- Cek: harus hanya muncul wind_baca dan wind_tambah. Hapus policy lain yang terlalu longgar.
select policyname, cmd, roles from pg_policies where tablename = 'wind_measurements';
