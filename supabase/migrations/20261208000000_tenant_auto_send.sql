begin;
alter table public.tenant_conversations add column if not exists auto_send_since timestamptz;
alter table public.tenant_messages add column if not exists ai_generated boolean not null default false;

create or replace function public.tenant_set_auto_send(p_owner text, p_connection text, p_chat text, p_enabled boolean)
returns boolean language plpgsql set search_path='' as $$
begin
  update public.tenant_conversations c
  set auto_send_since = case when p_enabled then coalesce(c.auto_send_since, clock_timestamp()) end
  where c.owner_id=p_owner and c.connection_id=p_connection and c.chat_id=p_chat
    and (not p_enabled or (c.ai_allowed and exists (
      select 1 from public.tenant_accounts a join public.tenant_connections b using(owner_id)
      where a.owner_id=p_owner and b.id=p_connection and a.enabled and a.consent_at is not null and b.enabled and b.can_reply)));
  return found;
end $$;

create or replace function public.tenant_reset_auto_send() returns trigger language plpgsql set search_path='' as $$
begin
  if not new.ai_allowed then new.auto_send_since := null; end if;
  return new;
end $$;
drop trigger if exists reset_auto_send on public.tenant_conversations;
create trigger reset_auto_send before update of ai_allowed on public.tenant_conversations
for each row execute function public.tenant_reset_auto_send();

create or replace function public.tenant_pause_auto_send() returns trigger language plpgsql set search_path='' as $$
begin
  update public.tenant_conversations set auto_send_since=null where owner_id=new.owner_id and auto_send_since is not null;
  return new;
end $$;
drop trigger if exists pause_auto_send on public.tenant_accounts;
create trigger pause_auto_send after update of enabled on public.tenant_accounts
for each row when (old.enabled and not new.enabled) execute function public.tenant_pause_auto_send();

-- Only future dashboard replies in an opted-in chat become writing examples.
create or replace function public.tenant_mark_reply_context() returns trigger language plpgsql set search_path='' as $$
begin
  if new.direction='outgoing' then
    new.ai_context := exists (
      select 1 from public.tenant_conversations c join public.tenant_accounts a using(owner_id)
      where c.owner_id=new.owner_id and c.connection_id=new.connection_id and c.chat_id=new.chat_id
      and a.enabled and a.consent_at is not null and c.ai_allowed and c.auto_send_since is not null);
  end if;
  return new;
end $$;
drop trigger if exists mark_reply_context on public.tenant_messages;
create trigger mark_reply_context before insert on public.tenant_messages
for each row execute function public.tenant_mark_reply_context();

-- The transaction reserves both the job and one send. A retry cannot claim it twice.
create or replace function public.tenant_claim_auto_send(p_owner text, p_update text, p_limit integer)
returns boolean language plpgsql set search_path='' as $$
begin
  update public.tenant_jobs j set status='sending', locked_at=now()
  where j.owner_id=p_owner and j.update_id=p_update and j.status='processing' and j.message_id is not null
    and exists (
      select 1 from public.tenant_conversations c join public.tenant_accounts a using(owner_id)
      join public.tenant_connections b on b.owner_id=c.owner_id and b.id=c.connection_id
      where c.owner_id=j.owner_id and c.connection_id=j.connection_id and c.chat_id=j.chat_id
        and c.ai_allowed and c.auto_send_since <= j.created_at and a.enabled and a.consent_at is not null
        and b.enabled and b.can_reply for share of c,a,b)
    and not exists (
      select 1 from public.tenant_messages m where m.owner_id=j.owner_id and m.connection_id=j.connection_id
        and m.chat_id=j.chat_id and m.direction='outgoing' and not m.ai_generated and m.id>j.message_id);
  if not found then return false; end if;
  if not public.tenant_budget(p_owner,p_limit) then
    update public.tenant_jobs set status='processing' where owner_id=p_owner and update_id=p_update;
    return false;
  end if;
  return true;
end $$;

create or replace function public.tenant_complete_auto_send(p_owner text, p_update text, p_text text, p_telegram bigint)
returns void language plpgsql set search_path='' as $$
declare j public.tenant_jobs;
begin
  update public.tenant_jobs set status='sent'
    where owner_id=p_owner and update_id=p_update and status in ('sending','uncertain') returning * into j;
  if found and j.message_id is not null then
    insert into public.tenant_messages(owner_id,connection_id,chat_id,direction,body,telegram_id,ai_generated)
      values(j.owner_id,j.connection_id,j.chat_id,'outgoing',p_text,p_telegram,true);
  end if;
end $$;

revoke all on function public.tenant_set_auto_send(text,text,text,boolean), public.tenant_claim_auto_send(text,text,integer),
  public.tenant_complete_auto_send(text,text,text,bigint), public.tenant_mark_reply_context(), public.tenant_reset_auto_send(), public.tenant_pause_auto_send() from public, anon, authenticated;
grant execute on function public.tenant_set_auto_send(text,text,text,boolean), public.tenant_claim_auto_send(text,text,integer),
  public.tenant_complete_auto_send(text,text,text,bigint) to service_role;
commit;
