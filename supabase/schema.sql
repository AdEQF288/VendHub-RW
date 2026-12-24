-- VendHub shop: slots, orders and payment slips.
-- Customers never touch tables directly; they call the functions below. Only the owner can read orders and slips.

create schema private;
revoke all on schema private from public;
grant usage on schema private to anon, authenticated;

create table private.owners (email text primary key check (email = lower(email)));

create table public.shop (
  id boolean primary key default true check (id),
  open boolean not null default false,
  promptpay text not null check (promptpay ~ '^0[0-9]{9}$')
);

create table public.slots (
  slot_id text primary key,
  status text not null check (status in ('available', 'sold_out', 'vacant', 'error')),
  name text check (char_length(name) <= 60),
  icon text,
  price int check (price between 1 and 50000),
  stock_count int not null default 0 check (stock_count >= 0),
  check (status not in ('available', 'sold_out') or (name is not null and price is not null)),
  check (status <> 'available' or stock_count > 0)
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  no bigint generated always as identity,
  slot_id text not null references public.slots,
  item_name text not null,
  icon text,
  qty int not null check (qty between 1 and 5),
  amount int not null check (amount > 0),
  status text not null default 'awaiting_payment'
    check (status in ('awaiting_payment', 'awaiting_review', 'paid', 'collected', 'rejected', 'expired', 'cancelled')),
  held int not null,            -- items taken out of stock for this order
  pickup_code text not null,
  slip_path text,
  slip_etag text,               -- MD5 computed by Storage, so the browser cannot fake it
  note text,
  client text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '15 minutes',
  slip_at timestamptz,
  reviewed_at timestamptz
);
create index on public.orders (status, created_at);
create index on public.orders (slot_id);
-- one slip pays for one order
create unique index orders_slip_once on public.orders (slip_etag) where status in ('awaiting_review', 'paid', 'collected');

/* ---------- Access ---------- */
create function private.is_owner() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from auth.users u join private.owners o on o.email = lower(u.email)
    where u.id = (select auth.uid()) and u.email_confirmed_at is not null)
$$;

alter table private.owners enable row level security;
alter table public.shop enable row level security;
alter table public.slots enable row level security;
alter table public.orders enable row level security;
revoke all on public.shop, public.slots, public.orders from anon, authenticated;
grant select on public.shop, public.slots to anon, authenticated;
grant update (open, promptpay) on public.shop to authenticated;
grant update (status, name, icon, price, stock_count) on public.slots to authenticated;
grant select on public.orders to authenticated;

create policy "anyone sees the shop" on public.shop for select to anon, authenticated using (true);
create policy "anyone sees the slots" on public.slots for select to anon, authenticated using (true);
create policy "owner edits the shop" on public.shop for update to authenticated using ((select private.is_owner())) with check ((select private.is_owner()));
create policy "owner edits slots" on public.slots for update to authenticated using ((select private.is_owner())) with check ((select private.is_owner()));
create policy "owner reads orders" on public.orders for select to authenticated using ((select private.is_owner()));

/* ---------- Stock ---------- */
create function private.give_back(o public.orders) returns void language sql security definer set search_path = '' as $$
  update public.slots set stock_count = stock_count + o.held, status = case when status = 'sold_out' and o.held > 0 then 'available' else status end
  where slot_id = o.slot_id
$$;

create function private.release_expired() returns void language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  for o in select * from public.orders where status = 'awaiting_payment' and expires_at < now() for update skip locked loop
    perform private.give_back(o);
    update public.orders set status = 'expired', held = 0 where id = o.id;
  end loop;
end $$;

-- What a customer may see of an order; the pickup code only after the owner confirms the money
create function private.order_view(o public.orders) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'no', o.no, 'slot_id', o.slot_id, 'item_name', o.item_name, 'icon', o.icon, 'qty', o.qty, 'amount', o.amount,
    'status', o.status, 'note', o.note, 'expires_at', o.expires_at,
    'pickup_code', case when o.status in ('paid', 'collected') then o.pickup_code end)
$$;

/* ---------- Customer ---------- */
create function public.create_order(p_slot text, p_qty int) returns jsonb language plpgsql security definer set search_path = '' as $$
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
  insert into public.orders (slot_id, item_name, icon, qty, amount, held, client, pickup_code)
    values (s.slot_id, s.name, s.icon, p_qty, s.price * p_qty, p_qty, who, lpad(floor(random() * 10000)::int::text, 4, '0')) returning * into o;
  return private.order_view(o);
end $$;

create function public.get_order(p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  perform private.release_expired();
  select * into o from public.orders where id = p_id;
  if not found then return null; end if;
  return private.order_view(o);
end $$;

create function public.cancel_order(p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  select * into o from public.orders where id = p_id and status = 'awaiting_payment' for update;
  if not found then raise exception 'order_not_open'; end if;
  perform private.give_back(o);
  update public.orders set status = 'cancelled', held = 0 where id = o.id returning * into o;
  return private.order_view(o);
end $$;

-- A slip is accepted after the time limit or a rejection too: the customer may already have paid
create function public.submit_slip(p_id uuid, p_path text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.orders; tag text; taken int;
begin
  select * into o from public.orders where id = p_id and status in ('awaiting_payment', 'expired', 'rejected') for update;
  if not found then raise exception 'order_not_open'; end if;
  select metadata->>'eTag' into tag from storage.objects where bucket_id = 'slips' and name = p_path and split_part(name, '/', 1) = p_id::text;
  if tag is null then raise exception 'slip_missing'; end if;
  if exists (select 1 from public.orders where slip_etag = tag and id <> o.id and status in ('awaiting_review', 'paid', 'collected')) then raise exception 'duplicate_slip'; end if;
  taken := o.held;
  if taken = 0 then
    select least(stock_count, o.qty) into taken from public.slots where slot_id = o.slot_id for update;
    update public.slots set stock_count = stock_count - taken, status = case when status = 'available' and stock_count = taken then 'sold_out' else status end
      where slot_id = o.slot_id;
  end if;
  update public.orders set status = 'awaiting_review', held = taken, slip_path = p_path, slip_etag = tag, slip_at = now(), note = null where id = o.id returning * into o;
  return private.order_view(o);
end $$;

/* ---------- Owner ---------- */
create function public.review_order(p_id uuid, p_approve boolean, p_note text default null) returns void language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  if not private.is_owner() then raise exception 'not_owner'; end if;
  select * into o from public.orders where id = p_id and status = 'awaiting_review' for update;
  if not found then raise exception 'order_not_open'; end if;
  if p_approve then
    update public.orders set status = 'paid', reviewed_at = now() where id = o.id;
  else
    perform private.give_back(o);
    update public.orders set status = 'rejected', held = 0, note = left(p_note, 200), reviewed_at = now() where id = o.id;
  end if;
end $$;

create function public.mark_collected(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner() then raise exception 'not_owner'; end if;
  update public.orders set status = 'collected' where id = p_id and status = 'paid';
  if not found then raise exception 'order_not_open'; end if;
end $$;

/* ---------- Slip pictures: private bucket, at most three per order ---------- */
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('slips', 'slips', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']);

create function private.can_upload_slip(p_name text) returns boolean language sql stable security definer set search_path = '' as $$
  select p_name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}$'
    and exists (select 1 from public.orders where id::text = split_part(p_name, '/', 1)
      and status in ('awaiting_payment', 'expired', 'rejected') and created_at > now() - interval '7 days')
    and (select count(*) from storage.objects where bucket_id = 'slips' and name like split_part(p_name, '/', 1) || '/%') < 3
$$;
create policy "customer adds a slip to an open order" on storage.objects for insert to anon, authenticated with check (bucket_id = 'slips' and private.can_upload_slip(name));
create policy "owner sees slips" on storage.objects for select to authenticated using (bucket_id = 'slips' and (select private.is_owner()));

/* ---------- Who may call what ---------- */
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.is_owner() to authenticated;
grant execute on function private.can_upload_slip(text) to anon, authenticated;
revoke execute on function public.create_order(text, int), public.get_order(uuid), public.cancel_order(uuid), public.submit_slip(uuid, text),
  public.review_order(uuid, boolean, text), public.mark_collected(uuid) from public, anon, authenticated;
grant execute on function public.create_order(text, int), public.get_order(uuid), public.cancel_order(uuid), public.submit_slip(uuid, text) to anon, authenticated;
grant execute on function public.review_order(uuid, boolean, text), public.mark_collected(uuid) to authenticated;

/* ---------- First stock ---------- */
insert into public.shop (open, promptpay) values (true, '0813254311');
insert into public.slots (slot_id, status, name, icon, price, stock_count) values
  ('A1', 'available', 'ซินธ์โคล่า', 'cola', 35, 6), ('A2', 'available', 'ราเมนนีออน', 'ramen', 59, 4),
  ('A3', 'vacant', null, null, null, 0), ('A4', 'available', 'แบตสำรอง', 'power', 490, 2),
  ('B1', 'available', 'แว่นไนต์ไรเดอร์', 'shades', 290, 1), ('B2', 'error', null, null, null, 0),
  ('B3', 'available', 'พวงกุญแจชิป', 'chip', 120, 5), ('B4', 'vacant', null, null, null, 0);
