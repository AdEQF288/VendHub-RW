-- VendHub slot rental. Run after schema.sql.
-- A tenant rents a slot for 30 days, sells from it, and the owner pays out what the slot has earned.

create extension if not exists pg_cron;

-- Owners are tied to the account, not to an e-mail address that someone else could register later
alter table private.owners add column user_id uuid references auth.users;
update private.owners o set user_id = u.id from auth.users u where lower(u.email) = o.email;
delete from private.owners where user_id is null;
alter table private.owners drop column email;
alter table private.owners add primary key (user_id);
create or replace function private.is_owner() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.owners where user_id = (select auth.uid()))
$$;

alter table public.shop add column rent int not null default 490 check (rent between 1 and 50000);
grant update (rent) on public.shop to authenticated;

alter table public.slots drop constraint slots_status_check;
alter table public.slots add constraint slots_status_check check (status in ('available', 'sold_out', 'vacant', 'rented', 'error'));
alter table public.slots add column seller text;   -- shown to customers
alter table public.orders add column tenant uuid references auth.users;  -- who earned the money; null is the owner
create index on public.orders (tenant);

create table public.rentals (
  id uuid primary key default gen_random_uuid(),
  no bigint generated always as identity,
  slot_id text not null references public.slots,
  tenant uuid not null references auth.users,
  shop_name text not null check (char_length(btrim(shop_name)) between 1 and 40),
  goods text not null check (char_length(btrim(goods)) between 1 and 200),
  promptpay text not null check (promptpay ~ '^0[0-9]{9}$'),  -- where the owner sends the earnings
  amount int not null check (amount > 0),
  status text not null default 'awaiting_payment'
    check (status in ('awaiting_payment', 'awaiting_review', 'active', 'ended', 'rejected', 'expired', 'cancelled')),
  slip_path text,
  slip_etag text,
  note text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '1 hour',
  slip_at timestamptz,
  reviewed_at timestamptz,
  starts_at timestamptz,
  ends_at timestamptz
);
create index on public.rentals (slot_id, status);
create index on public.rentals (tenant);
create unique index rentals_one_pending on public.rentals (tenant) where status in ('awaiting_payment', 'awaiting_review');
create unique index rentals_slip_once on public.rentals (slip_etag) where status in ('awaiting_review', 'active', 'ended');

create table public.payouts (
  id bigint generated always as identity primary key,
  tenant uuid not null references auth.users,
  amount int not null check (amount > 0),
  created_at timestamptz not null default now()
);
create index on public.payouts (tenant);

alter table public.rentals enable row level security;
alter table public.payouts enable row level security;
revoke all on public.rentals, public.payouts from anon, authenticated;
grant select on public.rentals to authenticated;
create policy "owner reads rentals" on public.rentals for select to authenticated using ((select private.is_owner()));

/* ---------- Helpers ---------- */
create function private.tenant_of(p_slot text) returns uuid language sql stable security definer set search_path = '' as $$
  select tenant from public.rentals where slot_id = p_slot and status = 'active' order by ends_at desc limit 1
$$;

-- A reserved slot goes back on offer when the request fails
create function private.free_slot(p_slot text) returns void language sql security definer set search_path = '' as $$
  update public.slots set status = 'vacant' where slot_id = p_slot and status = 'rented' and private.tenant_of(p_slot) is null
$$;

create function private.balance(p_tenant uuid) returns bigint language sql stable security definer set search_path = '' as $$
  select coalesce((select sum(amount) from public.orders where tenant = p_tenant and status in ('paid', 'collected')), 0)
    - coalesce((select sum(amount) from public.payouts where tenant = p_tenant), 0)
$$;

create function private.slip_used(p_tag text, p_id uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.orders where slip_etag = p_tag and id <> p_id and status in ('awaiting_review', 'paid', 'collected'))
    or exists (select 1 from public.rentals where slip_etag = p_tag and id <> p_id and status in ('awaiting_review', 'active', 'ended'))
$$;

-- Items go back only while the same seller still has the slot
create or replace function private.give_back(o public.orders) returns void language sql security definer set search_path = '' as $$
  update public.slots set stock_count = stock_count + o.held, status = case when status = 'sold_out' and o.held > 0 then 'available' else status end
  where slot_id = o.slot_id and private.tenant_of(o.slot_id) is not distinct from o.tenant
$$;

create or replace function private.release_expired() returns void language plpgsql security definer set search_path = '' as $$
declare o public.orders; r public.rentals;
begin
  for o in select * from public.orders where status = 'awaiting_payment' and expires_at < now() for update skip locked loop
    perform private.give_back(o);
    update public.orders set status = 'expired', held = 0 where id = o.id;
  end loop;
  for r in select * from public.rentals where status = 'awaiting_payment' and expires_at < now() for update skip locked loop
    update public.rentals set status = 'expired' where id = r.id;
    perform private.free_slot(r.slot_id);
  end loop;
  for r in select * from public.rentals where status = 'active' and ends_at < now() for update skip locked loop
    -- a renewal whose slip is still being checked keeps the slot open
    continue when exists (select 1 from public.rentals where slot_id = r.slot_id and tenant = r.tenant and status = 'awaiting_review');
    update public.rentals set status = 'ended' where id = r.id;
    -- closed until the owner has handed the goods back and offers the slot again
    if private.tenant_of(r.slot_id) is null then
      update public.slots set status = 'error', seller = null where slot_id = r.slot_id;
    end if;
  end loop;
end $$;

/* ---------- Customer: the same functions, now aware of the tenant ---------- */
create or replace function public.create_order(p_slot text, p_qty int) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.slots; o public.orders;
  h json := nullif(current_setting('request.headers', true), '')::json;
  who text := md5(coalesce(h->>'cf-connecting-ip', split_part(h->>'x-forwarded-for', ',', 1), 'unknown'));
begin
  if not (select open from public.shop) then raise exception 'shop_closed'; end if;
  if p_qty is null or p_qty not between 1 and 5 then raise exception 'bad_quantity'; end if;
  perform private.release_expired();
  -- shortcut: limits unpaid orders per network address, add a captcha if someone still empties the machine
  if (select count(*) from public.orders where client = who and status = 'awaiting_payment') >= 5 then raise exception 'too_many_orders'; end if;
  update public.slots set stock_count = stock_count - p_qty, status = case when stock_count = p_qty then 'sold_out' else status end
    where slot_id = p_slot and status = 'available' and stock_count >= p_qty returning * into s;
  if not found then raise exception 'out_of_stock'; end if;
  insert into public.orders (slot_id, item_name, icon, qty, amount, held, client, pickup_code, tenant)
    values (s.slot_id, s.name, s.icon, p_qty, s.price * p_qty, p_qty, who, lpad(floor(random() * 10000)::int::text, 4, '0'), private.tenant_of(s.slot_id)) returning * into o;
  return private.order_view(o);
end $$;

create or replace function public.submit_slip(p_id uuid, p_path text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.orders; tag text; taken int;
begin
  select * into o from public.orders where id = p_id and status in ('awaiting_payment', 'expired', 'rejected') for update;
  if not found then raise exception 'order_not_open'; end if;
  select metadata->>'eTag' into tag from storage.objects where bucket_id = 'slips' and name = p_path and split_part(name, '/', 1) = p_id::text;
  if tag is null then raise exception 'slip_missing'; end if;
  if private.slip_used(tag, o.id) then raise exception 'duplicate_slip'; end if;
  taken := o.held;
  if taken = 0 then
    select least(stock_count, o.qty) into taken from public.slots
      where slot_id = o.slot_id and private.tenant_of(o.slot_id) is not distinct from o.tenant for update;
    taken := coalesce(taken, 0);
    update public.slots set stock_count = stock_count - taken, status = case when status = 'available' and stock_count = taken then 'sold_out' else status end
      where slot_id = o.slot_id and taken > 0;
  end if;
  update public.orders set status = 'awaiting_review', held = taken, slip_path = p_path, slip_etag = tag, slip_at = now(), note = null where id = o.id returning * into o;
  return private.order_view(o);
end $$;

create or replace function private.can_upload_slip(p_name text) returns boolean language sql stable security definer set search_path = '' as $$
  select p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}$'
    and (exists (select 1 from public.orders where id::text = split_part(p_name, '/', 1)
        and status in ('awaiting_payment', 'expired', 'rejected') and created_at > now() - interval '7 days')
      or exists (select 1 from public.rentals where id::text = split_part(p_name, '/', 1) and tenant = (select auth.uid())
        and status in ('awaiting_payment', 'expired', 'rejected') and created_at > now() - interval '7 days'))
    and (select count(*) from storage.objects where bucket_id = 'slips' and name like split_part(p_name, '/', 1) || '/%') < 3
$$;

/* ---------- Tenant ---------- */
-- Asking for a slot you already hold is a renewal
create function public.request_rental(p_slot text, p_shop_name text, p_goods text, p_promptpay text) returns uuid language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); s public.slots; new_id uuid;
begin
  perform private.release_expired();
  if exists (select 1 from public.rentals where tenant = me and status in ('awaiting_payment', 'awaiting_review')) then raise exception 'rental_pending'; end if;
  select * into s from public.slots where slot_id = p_slot for update;
  if private.tenant_of(p_slot) is distinct from me then
    if s.status is distinct from 'vacant' then raise exception 'slot_taken'; end if;
    update public.slots set status = 'rented' where slot_id = p_slot;
  end if;
  insert into public.rentals (slot_id, tenant, shop_name, goods, promptpay, amount)
    values (p_slot, me, btrim(p_shop_name), btrim(p_goods), p_promptpay, (select rent from public.shop)) returning id into new_id;
  return new_id;
end $$;

create function public.cancel_rental(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare r public.rentals;
begin
  update public.rentals set status = 'cancelled' where id = p_id and tenant = auth.uid() and status = 'awaiting_payment' returning * into r;
  if not found then raise exception 'order_not_open'; end if;
  perform private.free_slot(r.slot_id);
end $$;

create function public.submit_rental_slip(p_id uuid, p_path text) returns void language plpgsql security definer set search_path = '' as $$
declare r public.rentals; s public.slots; tag text;
begin
  select * into r from public.rentals where id = p_id and tenant = auth.uid() and status in ('awaiting_payment', 'expired', 'rejected') for update;
  if not found then raise exception 'order_not_open'; end if;
  if exists (select 1 from public.rentals where tenant = r.tenant and id <> r.id and status in ('awaiting_payment', 'awaiting_review')) then raise exception 'rental_pending'; end if;
  select metadata->>'eTag' into tag from storage.objects where bucket_id = 'slips' and name = p_path and split_part(name, '/', 1) = p_id::text;
  if tag is null then raise exception 'slip_missing'; end if;
  if private.slip_used(tag, r.id) then raise exception 'duplicate_slip'; end if;
  if r.status <> 'awaiting_payment' and private.tenant_of(r.slot_id) is distinct from r.tenant then
    select * into s from public.slots where slot_id = r.slot_id for update;
    if s.status <> 'vacant' then raise exception 'slot_taken'; end if;
    update public.slots set status = 'rented' where slot_id = r.slot_id;
  end if;
  update public.rentals set status = 'awaiting_review', slip_path = p_path, slip_etag = tag, slip_at = now(), note = null where id = r.id;
end $$;

-- p_was is the stock the tenant saw; a sale in between must not be overwritten
create function public.save_my_slot(p_slot text, p_was int, p_name text, p_icon text, p_price int, p_stock int) returns void language plpgsql security definer set search_path = '' as $$
declare s public.slots;
begin
  select * into s from public.slots where slot_id = p_slot for update;
  if auth.uid() is null or private.tenant_of(p_slot) is distinct from auth.uid() then raise exception 'not_tenant'; end if;
  if s.status not in ('rented', 'available', 'sold_out') then raise exception 'slot_closed'; end if;
  if s.stock_count is distinct from p_was then raise exception 'stock_changed'; end if;
  if coalesce(char_length(btrim(p_name)), 0) = 0 or p_price is null or p_icon is null or p_icon not in ('cola', 'ramen', 'power', 'shades', 'chip')
    or p_stock is null or p_stock not between 0 and 999 then raise exception 'bad_item'; end if;
  update public.slots set name = btrim(p_name), icon = p_icon, price = p_price, stock_count = p_stock,
    status = case when p_stock > 0 then 'available' else 'sold_out' end where slot_id = p_slot;
end $$;

-- Everything the tenant's page shows. Pickup codes and customers' slips stay with the owner.
create function public.my_desk() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'balance', private.balance(auth.uid()),
    'slots', (select coalesce(jsonb_agg(to_jsonb(s) || jsonb_build_object('ends_at', r.ends_at, 'shop_name', r.shop_name, 'goods', r.goods, 'promptpay', r.promptpay) order by s.slot_id), '[]')
      from public.slots s join lateral (select * from public.rentals where slot_id = s.slot_id and status = 'active' order by ends_at desc limit 1) r on r.tenant = auth.uid()),
    'rental', (select to_jsonb(r) - 'slip_etag' - 'slip_path' from public.rentals r where tenant = auth.uid() order by created_at desc limit 1),
    'sales', (select coalesce(jsonb_agg(x), '[]') from (select no, slot_id, item_name, qty, amount, status, reviewed_at from public.orders
      where tenant = auth.uid() and status in ('paid', 'collected') order by reviewed_at desc limit 50) x),
    'payouts', (select coalesce(jsonb_agg(x), '[]') from (select amount, created_at from public.payouts where tenant = auth.uid() order by id desc limit 20) x))
$$;

/* ---------- Owner ---------- */
create function public.review_rental(p_id uuid, p_approve boolean, p_note text default null) returns void language plpgsql security definer set search_path = '' as $$
declare r public.rentals; renewal boolean; start timestamptz;
begin
  if not private.is_owner() then raise exception 'not_owner'; end if;
  select * into r from public.rentals where id = p_id and status = 'awaiting_review' for update;
  if not found then raise exception 'order_not_open'; end if;
  if not p_approve then
    update public.rentals set status = 'rejected', note = left(p_note, 200), reviewed_at = now() where id = r.id;
    perform private.free_slot(r.slot_id);
    return;
  end if;
  renewal := private.tenant_of(r.slot_id) is not null;
  start := greatest(now(), (select max(ends_at) from public.rentals where slot_id = r.slot_id and status = 'active'));
  update public.rentals set status = 'active', reviewed_at = now(), starts_at = start, ends_at = start + interval '30 days' where id = r.id;
  if renewal then
    update public.slots set seller = r.shop_name where slot_id = r.slot_id;
  else
    update public.slots set status = 'rented', seller = r.shop_name, name = null, icon = null, price = null, stock_count = 0 where slot_id = r.slot_id;
  end if;
end $$;

create function public.tenant_balances() returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_owner() then raise exception 'not_owner'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('tenant', r.tenant, 'shop_name', r.shop_name, 'promptpay', r.promptpay, 'balance', private.balance(r.tenant)) order by r.shop_name), '[]')
    from (select distinct on (tenant) * from public.rentals where status in ('active', 'ended') order by tenant, reviewed_at desc) r);
end $$;

-- Records a transfer the owner has already made in the banking app
create function public.record_payout(p_tenant uuid, p_amount int) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner() then raise exception 'not_owner'; end if;
  perform pg_advisory_xact_lock(hashtext(p_tenant::text));
  if p_amount is null or p_amount < 1 or p_amount > private.balance(p_tenant) then raise exception 'bad_payout'; end if;
  insert into public.payouts (tenant, amount) values (p_tenant, p_amount);
end $$;

/* ---------- Who may call what ---------- */
revoke execute on function private.tenant_of(text), private.free_slot(text), private.balance(uuid), private.slip_used(text, uuid) from public, anon, authenticated;
revoke execute on function public.request_rental(text, text, text, text), public.cancel_rental(uuid), public.submit_rental_slip(uuid, text),
  public.save_my_slot(text, int, text, text, int, int), public.my_desk(), public.review_rental(uuid, boolean, text), public.tenant_balances(), public.record_payout(uuid, int) from public, anon;
grant execute on function public.request_rental(text, text, text, text), public.cancel_rental(uuid), public.submit_rental_slip(uuid, text),
  public.save_my_slot(text, int, text, text, int, int), public.my_desk(), public.review_rental(uuid, boolean, text), public.tenant_balances(), public.record_payout(uuid, int) to authenticated;

-- Unpaid orders and finished rentals are released every minute, even when nobody has the shop open
select cron.schedule('vendhub-release', '* * * * *', 'select private.release_expired()');
select cron.schedule('vendhub-cron-log', '0 20 * * *', $$delete from cron.job_run_details where end_time < now() - interval '2 days'$$);
