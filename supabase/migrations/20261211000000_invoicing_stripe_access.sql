begin;

create table if not exists public.invoicing_stripe_access (
  user_id uuid primary key references auth.users(id) on delete cascade,
  stripe_customer_id text not null unique,
  access_until timestamptz
);

alter table public.invoicing_stripe_access enable row level security;
revoke all on public.invoicing_stripe_access from public, anon, authenticated;
grant select, insert, update on public.invoicing_stripe_access to service_role;

create or replace function public.has_verified_invoicing_subscription()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.invoicing_stripe_access
    where user_id = (select auth.uid())
      and access_until > now()
  );
$$;

revoke all on function public.has_verified_invoicing_subscription() from public;
grant execute on function public.has_verified_invoicing_subscription() to anon, authenticated;

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'invoicing_profiles', 'invoicing_customers', 'invoicing_invoices'
  ] loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('drop policy if exists require_paid_invoicing on public.%I', table_name);
    execute format(
      'create policy require_paid_invoicing on public.%I as restrictive
       for all to anon, authenticated
       using ((select public.has_verified_invoicing_subscription()))
       with check ((select public.has_verified_invoicing_subscription()))',
      table_name
    );
  end loop;
end;
$$;

commit;
