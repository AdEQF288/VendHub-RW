-- Read-only export for the owner's Google Sheet. Run after rentals.sql.
-- Apps Script sends a key that only the owner can create. Only its hash is stored, and a new key replaces the old one.

create table private.sheet_key (
  id boolean primary key default true check (id),
  hash text not null
);

create function public.new_sheet_key() returns text language plpgsql security definer set search_path = '' as $$
declare k text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if not private.is_owner() then raise exception 'not_owner'; end if;
  insert into private.sheet_key (hash) values (encode(sha256(convert_to(k, 'UTF8')), 'hex'))
    on conflict (id) do update set hash = excluded.hash;
  return k;
end $$;

-- No slips, pickup codes, phone numbers or e-mail addresses leave the database
create function public.sheet_export(p_key text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from private.sheet_key where hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex')) then raise exception 'bad_key'; end if;
  return jsonb_build_object(
    -- shortcut: the latest 5000 of each, page the export when the shop outgrows that
    'orders', (select coalesce(jsonb_agg(x order by x.no), '[]') from (select o.no, o.created_at, o.slot_id, o.item_name, o.qty, o.amount, o.status, o.reviewed_at,
        (select r.shop_name from public.rentals r where r.tenant = o.tenant and r.slot_id = o.slot_id and r.starts_at <= o.created_at order by r.starts_at desc limit 1) seller
      from public.orders o order by o.no desc limit 5000) x),
    'rentals', (select coalesce(jsonb_agg(x order by x.no), '[]') from (select no, created_at, slot_id, shop_name, goods, amount, status, starts_at, ends_at
      from public.rentals order by no desc limit 5000) x),
    'balances', (select coalesce(jsonb_agg(jsonb_build_object('shop_name', b.shop_name, 'balance', private.balance(b.tenant)) order by b.shop_name), '[]')
      from (select distinct on (tenant) tenant, shop_name from public.rentals where status in ('active', 'ended') order by tenant, reviewed_at desc) b));
end $$;

revoke execute on function public.new_sheet_key(), public.sheet_export(text) from public, anon, authenticated;
grant execute on function public.new_sheet_key() to authenticated;
grant execute on function public.sheet_export(text) to anon;
