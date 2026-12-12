-- Sage phase 2: linked GitHub / Supabase accounts, the AI's activity log,
-- and per-chat repository / project choice.

-- ---------- per-chat context ----------
-- context: {"repo": "owner/name", "branch": "...", "project": {"ref": "...", "name": "..."}}
alter table public.conversations
  add column if not exists context jsonb not null default '{}'::jsonb,
  add column if not exists auto_approve boolean not null default false;

-- ---------- linked accounts (no secrets here) ----------
create table if not exists public.connections (
  user_id    uuid not null references auth.users (id) on delete cascade,
  provider   text not null check (provider in ('github', 'supabase')),
  method     text not null check (method in ('oauth', 'token')),
  account    jsonb not null default '{}'::jsonb,  -- login, name, avatar …
  settings   jsonb not null default '{}'::jsonb,  -- e.g. {"main_ok": ["owner/repo"]}
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, provider)
);

-- ---------- the access tokens (encrypted; only the server can read them) ----------
create table if not exists public.connection_tokens (
  user_id            uuid not null,
  provider           text not null,
  access_token       text not null,
  refresh_token      text,
  expires_at         timestamptz,
  refresh_expires_at timestamptz,
  updated_at         timestamptz not null default now(),
  primary key (user_id, provider),
  foreign key (user_id, provider) references public.connections (user_id, provider) on delete cascade
);

-- ---------- activity log ----------
create table if not exists public.tool_runs (
  id              bigint generated always as identity primary key,
  user_id         uuid not null references auth.users (id) on delete cascade,
  conversation_id uuid references public.conversations (id) on delete set null,
  tool            text not null,
  title           text not null,
  kind            text not null check (kind in ('read', 'write')),
  status          text not null check (status in ('ok', 'error', 'denied')),
  link            text,
  detail          text,
  created_at      timestamptz not null default now()
);
create index if not exists tool_runs_user_created_idx on public.tool_runs (user_id, created_at desc);

-- ---------- access ----------
alter table public.connections       enable row level security;
alter table public.connection_tokens enable row level security;
alter table public.tool_runs         enable row level security;

-- People can see their own links and activity; all changes go through the
-- server functions. Tokens are never readable from the browser.
revoke all on public.connections, public.connection_tokens, public.tool_runs from anon, authenticated;
grant select on public.connections, public.tool_runs to authenticated;

drop policy if exists "own connections: read" on public.connections;
create policy "own connections: read" on public.connections for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "own activity: read" on public.tool_runs;
create policy "own activity: read" on public.tool_runs for select to authenticated
  using (user_id = (select auth.uid()));
