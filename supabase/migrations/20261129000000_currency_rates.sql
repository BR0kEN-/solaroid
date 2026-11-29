create table public.currency_rates (
  date date primary key,
  updated_at timestamptz not null default now(),
  uah_usd_rate float8 not null check (uah_usd_rate > 0),
  uah_eur_rate float8 not null check (uah_eur_rate > 0)
);

create trigger currency_rates_set_updated_at
before update on public.currency_rates
for each row
execute function public.set_updated_at();

alter table public.currency_rates enable row level security;
