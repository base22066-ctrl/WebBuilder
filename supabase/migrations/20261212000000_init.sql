-- Sage: tables for profiles, chats and messages.
-- Every row belongs to one user, and row level security makes sure
-- people can only ever read or change their own rows.

-- ---------- profiles ----------
create table if not exists public.profiles (
  user_id             uuid primary key references auth.users (id) on delete cascade,
  username            text not null unique,
  display_name        text not null default '',
  custom_instructions text not null default '',
  model               text not null default 'fast' check (model in ('fast', 'think')),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- ---------- conversations ----------
create table if not exists public.conversations (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title      text not null default 'New chat',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists conversations_user_updated_idx
  on public.conversations (user_id, updated_at desc);

-- ---------- messages ----------
create table if not exists public.messages (
  id              uuid primary key default gen_random_uuid(),
  seq             bigint generated always as identity,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  role            text not null check (role in ('user', 'assistant')),
  content         text not null default '',
  feedback        smallint check (feedback in (-1, 1)),
  meta            jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now()
);
create index if not exists messages_conversation_seq_idx
  on public.messages (conversation_id, seq);
create index if not exists messages_user_idx
  on public.messages (user_id);

-- A new message moves its chat to the top of the list.
create or replace function public.touch_conversation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.conversations set updated_at = now() where id = new.conversation_id;
  return new;
end;
$$;

drop trigger if exists messages_touch_conversation on public.messages;
create trigger messages_touch_conversation
  after insert on public.messages
  for each row execute function public.touch_conversation();

-- ---------- access ----------
alter table public.profiles      enable row level security;
alter table public.conversations enable row level security;
alter table public.messages      enable row level security;

revoke all on public.profiles, public.conversations, public.messages from anon;
grant select, insert, update, delete on public.profiles, public.conversations, public.messages to authenticated;

-- profiles: only the signup function (service role) creates them, so an
-- account made any other way (for example Supabase's own public sign up)
-- has no profile and cannot use the app or the AI.
drop policy if exists "own profile: read"   on public.profiles;
drop policy if exists "own profile: insert" on public.profiles;
drop policy if exists "own profile: update" on public.profiles;
create policy "own profile: read"   on public.profiles for select to authenticated
  using (user_id = (select auth.uid()));
create policy "own profile: update" on public.profiles for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke insert, delete on public.profiles from authenticated;

-- conversations (only for accounts that have a profile)
drop policy if exists "own chats: all" on public.conversations;
create policy "own chats: all" on public.conversations for all to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.profiles p where p.user_id = (select auth.uid()))
  );

-- messages (a message can only be added to one of your own chats)
drop policy if exists "own messages: read"   on public.messages;
drop policy if exists "own messages: insert" on public.messages;
drop policy if exists "own messages: update" on public.messages;
drop policy if exists "own messages: delete" on public.messages;
create policy "own messages: read" on public.messages for select to authenticated
  using (user_id = (select auth.uid()));
create policy "own messages: insert" on public.messages for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.conversations c
      where c.id = conversation_id and c.user_id = (select auth.uid())
    )
  );
create policy "own messages: update" on public.messages for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own messages: delete" on public.messages for delete to authenticated
  using (user_id = (select auth.uid()));
