begin;
revoke all on public.sl_order_change_requests from public, anon, authenticated;
drop table if exists public.sl_order_change_requests;
commit;
