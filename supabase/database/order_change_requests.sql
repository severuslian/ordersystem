begin;

create extension if not exists pgcrypto;

create table if not exists public.sl_order_change_requests (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references public.sl_orders(id) on delete restrict,
  channel_code text not null,
  message text not null check (char_length(btrim(message)) between 1 and 2000),
  status text not null default 'pending' check (status in ('pending','handled','rejected')),
  admin_note text,
  created_at timestamptz not null default now(),
  handled_at timestamptz
);

create index if not exists sl_order_change_requests_order_idx
  on public.sl_order_change_requests(order_id, created_at desc);
create index if not exists sl_order_change_requests_channel_idx
  on public.sl_order_change_requests(channel_code, created_at desc);
create index if not exists sl_order_change_requests_pending_idx
  on public.sl_order_change_requests(status, created_at desc)
  where status = 'pending';

alter table public.sl_order_change_requests enable row level security;
revoke all on public.sl_order_change_requests from public, anon, authenticated;
grant all on public.sl_order_change_requests to service_role;

commit;
