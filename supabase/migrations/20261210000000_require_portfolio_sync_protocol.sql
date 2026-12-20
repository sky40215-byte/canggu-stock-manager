-- Older browser bundles use unconditional upsert and can overwrite a newer
-- account snapshot. Require the new client protocol on every write.
-- Existing rows remain readable and acquire this marker on their next save.
create or replace function public.require_portfolio_sync_protocol()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.data->>'_syncProtocol' is distinct from '2' then
    raise exception 'Please refresh the app before saving portfolio'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists require_portfolio_sync_protocol on public.portfolio_data;
create trigger require_portfolio_sync_protocol
before insert or update on public.portfolio_data
for each row execute function public.require_portfolio_sync_protocol();
