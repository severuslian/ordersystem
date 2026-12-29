begin;

alter table public.sl_restock_imports add column if not exists source_key text;
update public.sl_restock_imports
set source_key = coalesce(nullif(btrim(channel_code)||'::'||btrim(source_order_no), '::'), source_hash)
where source_key is null;
alter table public.sl_restock_imports alter column source_key set not null;
alter table public.sl_restock_imports drop constraint if exists sl_restock_imports_source_hash_key;
create unique index if not exists sl_restock_imports_source_key_idx on public.sl_restock_imports(source_key);
create index if not exists sl_restock_imports_source_hash_idx on public.sl_restock_imports(source_hash);

alter table public.sl_orders add column if not exists source_order_no text;
alter table public.sl_orders add column if not exists source_branch text;
alter table public.sl_orders add column if not exists source_import_hash text;
drop index if exists public.sl_orders_one_pending_per_channel;
create unique index if not exists sl_orders_pending_without_source
  on public.sl_orders(upper(channel_code))
  where status='pending' and (source_order_no is null or btrim(source_order_no)='');
create unique index if not exists sl_orders_channel_source_po
  on public.sl_orders(upper(channel_code),btrim(source_order_no))
  where source_order_no is not null and btrim(source_order_no)<>'';

create or replace function public.sl_create_restock_order_atomic(
  p_buyer_email text,
  p_channel_code text,
  p_currency_code text,
  p_language text,
  p_items jsonb,
  p_source_order_no text,
  p_source_branch text,
  p_source_import_hash text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing public.sl_orders%rowtype;
  v_result jsonb;
  v_id text;
begin
  if nullif(btrim(p_source_order_no),'') is null then
    raise exception 'SOURCE_ORDER_REQUIRED';
  end if;
  select * into v_existing
  from public.sl_orders
  where upper(channel_code)=upper(trim(p_channel_code))
    and btrim(source_order_no)=btrim(p_source_order_no)
  order by created_at desc limit 1;
  if found then
    return jsonb_build_object('duplicate',true,'id',v_existing.id,'orderNo',v_existing.order_no,'status',v_existing.status);
  end if;
  v_result := public.sl_create_order_atomic(p_buyer_email,p_channel_code,p_currency_code,p_language,p_items);
  v_id := v_result->>'id';
  update public.sl_orders
  set source_order_no=btrim(p_source_order_no), source_branch=nullif(btrim(p_source_branch),''), source_import_hash=nullif(btrim(p_source_import_hash),'')
  where id=v_id;
  return v_result;
exception when unique_violation then
  select * into v_existing from public.sl_orders
  where upper(channel_code)=upper(trim(p_channel_code)) and btrim(source_order_no)=btrim(p_source_order_no)
  order by created_at desc limit 1;
  if found then return jsonb_build_object('duplicate',true,'id',v_existing.id,'orderNo',v_existing.order_no,'status',v_existing.status); end if;
  raise;
end;
$$;
revoke all on function public.sl_create_restock_order_atomic(text,text,text,text,jsonb,text,text,text) from public,anon,authenticated;
grant execute on function public.sl_create_restock_order_atomic(text,text,text,text,jsonb,text,text,text) to service_role;

commit;
