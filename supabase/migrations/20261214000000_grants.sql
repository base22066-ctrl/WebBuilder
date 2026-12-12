-- Newer Supabase projects no longer give the server roles access to new tables
-- automatically. Grant it explicitly so the edge functions (service role) and
-- signed-in users (authenticated, still limited by row level security) can
-- use the tables. Safe to run again.

grant usage on schema public to service_role, authenticated;

grant select, insert, update, delete on
  public.profiles, public.conversations, public.messages,
  public.connections, public.connection_tokens, public.tool_runs
  to service_role;

grant select, insert, update, delete on
  public.profiles, public.conversations, public.messages
  to authenticated;
grant select on public.connections, public.tool_runs to authenticated;

grant usage, select on all sequences in schema public to service_role, authenticated;
grant execute on function public.touch_conversation() to service_role, authenticated;
