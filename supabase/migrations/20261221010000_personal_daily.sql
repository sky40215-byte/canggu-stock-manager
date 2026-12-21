create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create table public.portfolio_daily (
 user_id uuid not null references auth.users(id) on delete cascade,
 day date not null, snapshot jsonb not null,
 primary key (user_id, day)
);
create table public.portfolio_notices (
 user_id uuid not null references auth.users(id) on delete cascade,
 event_key text not null, note text not null, day date not null,
 primary key (user_id, event_key)
);
create index portfolio_notices_recent on public.portfolio_notices(user_id,day desc);
create table public.portfolio_devices (
 endpoint text primary key, user_id uuid not null references auth.users(id) on delete cascade,
 categories jsonb not null, created_at timestamptz default now()
);
create index portfolio_devices_owner on public.portfolio_devices(user_id);
create table public.portfolio_jobs (
 id uuid primary key default gen_random_uuid(), payload jsonb not null, expires_at timestamptz not null default now()+interval '3 minutes'
);
create table public.portfolio_service (
 id boolean primary key check(id), vapid jsonb
);
insert into public.portfolio_service(id) values(true);
alter table public.portfolio_daily enable row level security;
alter table public.portfolio_notices enable row level security;
alter table public.portfolio_devices enable row level security;
alter table public.portfolio_jobs enable row level security;
alter table public.portfolio_service enable row level security;
revoke all on public.portfolio_daily,public.portfolio_notices,public.portfolio_devices,public.portfolio_jobs,public.portfolio_service from public,anon,authenticated;
grant all on public.portfolio_daily,public.portfolio_notices,public.portfolio_devices,public.portfolio_jobs,public.portfolio_service to service_role;
grant select on public.portfolio_daily,public.portfolio_notices to authenticated;
create policy read_my_daily on public.portfolio_daily for select to authenticated using ((select auth.uid())=user_id);
create policy read_my_notices on public.portfolio_notices for select to authenticated using ((select auth.uid())=user_id);

-- Only the cron job (postgres) and the authenticated worker have access to its credential.
select vault.create_secret(gen_random_uuid()::text || gen_random_uuid()::text, 'duangu_schedule_key');
create function public.duangu_check_schedule(credential text)
returns boolean language sql security definer set search_path='' as $$
 select exists(select 1 from vault.decrypted_secrets where name='duangu_schedule_key' and decrypted_secret=credential)
$$;
revoke all on function public.duangu_check_schedule(text) from public,anon,authenticated;
grant execute on function public.duangu_check_schedule(text) to service_role;

create or replace function public.require_portfolio_sync_protocol()
returns trigger language plpgsql set search_path = '' as $$
begin
 if new.data->>'_syncProtocol' is distinct from '2'
 or (tg_op = 'UPDATE' and old.data ? 'cashAccount' and not (new.data ?& array['cashAccount','brokerChecks','etfWeights'])) then
   raise exception 'Please refresh the app before saving portfolio' using errcode='P0001';
 end if;
 return new;
end;
$$;
