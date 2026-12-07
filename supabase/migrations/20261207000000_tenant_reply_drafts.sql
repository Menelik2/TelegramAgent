alter table public.tenant_messages add column if not exists ai_draft text;

alter table public.tenant_jobs drop constraint if exists tenant_jobs_status_check;
alter table public.tenant_jobs add constraint tenant_jobs_status_check
  check (status in ('pending','processing','sending','sent','drafted','cancelled','failed','uncertain'));

create or replace function public.tenant_save_reply_draft(p_owner text, p_update text, p_draft text)
returns boolean language plpgsql set search_path = '' as $$
declare
  target bigint;
begin
  update public.tenant_jobs set status = 'drafted'
    where owner_id = p_owner and update_id = p_update and status = 'processing' and message_id is not null
    returning message_id into target;
  if not found then return false; end if;

  update public.tenant_messages set ai_draft = left(p_draft, 4096)
    where id = target and owner_id = p_owner and direction = 'incoming';
  if not found then raise exception 'Draft target unavailable'; end if;
  return true;
end $$;

revoke all on function public.tenant_save_reply_draft(text,text,text) from public, anon, authenticated;
grant execute on function public.tenant_save_reply_draft(text,text,text) to service_role;

create or replace function public.tenant_retention() returns void language plpgsql set search_path='' as $$
begin
  update public.tenant_jobs set status='cancelled' where created_at < now()-interval '7 days' and status in ('pending','processing','uncertain');
  delete from public.tenant_messages where created_at < now()-interval '7 days';
  delete from public.tenant_jobs where created_at < now()-interval '7 days' and status in ('sent','drafted','cancelled','failed');
  delete from public.tenant_control_updates where created_at < now()-interval '7 days';
  delete from public.tenant_daily_usage where day < current_date-30;
end $$;

alter table public.tenant_daily_usage add column if not exists drafted integer not null default 0;

create or replace function public.tenant_prepare_ai_reply(p_owner text, p_connection text, p_chat text, p_update text, p_limit integer)
returns text language plpgsql set search_path = '' as $$
begin
  -- Match ingest's usage-then-conversation lock order, including after midnight.
  insert into public.tenant_daily_usage(owner_id,day) values(p_owner,current_date)
  on conflict(owner_id,day) do nothing;
  perform 1 from public.tenant_daily_usage where owner_id = p_owner and day = current_date for update;
  if not exists (
    select 1 from public.tenant_jobs j
    join public.tenant_conversations c using (owner_id, connection_id, chat_id)
    join public.tenant_accounts a using (owner_id)
    join public.tenant_connections b on b.id = j.connection_id and b.owner_id = j.owner_id
    where j.update_id = p_update and j.owner_id = p_owner and j.connection_id = p_connection
      and j.chat_id = p_chat and j.status = 'processing' and j.message_id is not null
      and c.ai_allowed and a.enabled and a.consent_at is not null and b.enabled and b.can_reply
    for share of c
  ) then return 'cancelled'; end if;
  -- Draft generation must leave the manual send quota available.
  update public.tenant_daily_usage set drafted = drafted + 1
    where owner_id = p_owner and day = current_date and drafted < p_limit;
  if not found then return 'failed'; end if;
  return 'ready';
end $$;

