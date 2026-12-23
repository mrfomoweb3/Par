-- Par agent store. Applied idempotently at agent boot.
create table if not exists ticks (
  tick bigint primary key,
  ts bigint not null,
  mode text not null,
  worst_symbol text,
  worst_band text,
  worst_score int,
  total_usd double precision not null
);
create table if not exists scores (
  tick bigint not null,
  symbol text not null,
  score int not null,
  band text not null,
  signals jsonb not null,
  primary key (tick, symbol)
);
create table if not exists incidents (
  id text primary key,
  body jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists plans (
  hash text primary key,
  tick bigint not null,
  source text not null,
  body jsonb not null,
  created_at timestamptz not null default now()
);
create table if not exists txs (
  id text primary key,
  body jsonb not null,
  created_at timestamptz not null default now()
);
create table if not exists shadow_events (
  id text primary key,
  body jsonb not null,
  created_at timestamptz not null default now()
);
create table if not exists lessons (
  id bigserial primary key,
  text text not null,
  created_at timestamptz not null default now()
);
