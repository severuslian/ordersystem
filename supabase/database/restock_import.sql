begin;

create table if not exists public.sl_restock_imports (
  id uuid primary key default gen_random_uuid(),
  source_hash text not null unique,
  source_filename text not null,
  format text not null check (format in ('pdf','xlsx')),
  channel_code text not null,
  source_order_no text,
  delivery_date text,
  status text not null default 'previewed' check (status in ('previewed','created','rejected')),
  payload jsonb not null default '{}'::jsonb,
  order_ids text[] not null default '{}'::text[],
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists sl_restock_imports_created_idx
  on public.sl_restock_imports(created_at desc);

create table if not exists public.sl_restock_mappings (
  id uuid primary key default gen_random_uuid(),
  channel_code text not null,
  external_sku text not null,
  product_id text not null,
  source_name text,
  last_seen_at timestamptz not null default now(),
  unique(channel_code, external_sku)
);

create index if not exists sl_restock_mappings_product_idx
  on public.sl_restock_mappings(product_id);

alter table public.sl_restock_imports enable row level security;
alter table public.sl_restock_mappings enable row level security;
revoke all on public.sl_restock_imports from anon, authenticated;
revoke all on public.sl_restock_mappings from anon, authenticated;
grant all on public.sl_restock_imports to service_role;
grant all on public.sl_restock_mappings to service_role;

commit;
