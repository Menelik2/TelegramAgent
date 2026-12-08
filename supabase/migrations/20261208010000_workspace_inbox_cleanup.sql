-- Install the workspace cleanup function. Deletion happens only when the RPC is called.
create or replace function public.clear_agent_message_history() returns bigint
language plpgsql security invoker set search_path = '' as $$
declare removed bigint;
begin
  -- Message inserts also create conversation records. Serialize them with cleanup.
  lock table public.agent_messages in share row exclusive mode;
  -- Both predicates use non-null primary-key columns. Supabase safeupdate requires
  -- an explicit WHERE clause on each DELETE, including statements inside an RPC.
  delete from public.agent_messages where id is not null;
  get diagnostics removed = row_count;
  delete from public.agent_conversations where business_connection_id is not null;
  return removed;
end;
$$;
revoke all on function public.clear_agent_message_history() from public, anon, authenticated;
grant execute on function public.clear_agent_message_history() to service_role;
