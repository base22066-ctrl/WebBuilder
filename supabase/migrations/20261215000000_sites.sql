-- Sage phase 3: websites made with the Wizard.
-- One row per website. The files live in the Projects repository on GitHub;
-- this table remembers the name, description, data tables and change history.
-- Only the server (the "sites" function) reads or writes it.

create table if not exists public.sites (
  slug        text primary key check (slug ~ '^[a-z][a-z0-9-]{1,29}$'),
  user_id     uuid not null references auth.users (id) on delete cascade,
  title       text not null default '',
  description text not null default '',
  lang        text not null default 'en',
  tables      jsonb not null default '[]'::jsonb,   -- the website's data tables (plain description)
  history     jsonb not null default '[]'::jsonb,   -- [{at, request, sha}] newest first
  last_sha    text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table public.sites enable row level security;
revoke all on public.sites from anon, authenticated;
grant select, insert, update, delete on public.sites to service_role;
