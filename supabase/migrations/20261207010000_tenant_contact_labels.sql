alter table public.tenant_conversations add column if not exists contact_label text;

create or replace function public.tenant_ingest_with_contact(
  p_update text, p_connection text, p_chat text, p_text text, p_telegram bigint, p_contact_label text
)
returns void language plpgsql set search_path = '' as $$
begin
  -- Use the same update lock as ingest so a redelivery cannot replace a label.
  perform pg_advisory_xact_lock(hashtextextended(p_update, 0));
  if exists (select 1 from public.tenant_jobs where update_id = p_update) then
    return;
  end if;

  perform public.tenant_ingest(p_update, p_connection, p_chat, p_text, p_telegram);
  update public.tenant_conversations c
    set contact_label = left(nullif(btrim(p_contact_label), ''), 128)
    from public.tenant_jobs j
    where j.update_id = p_update and j.message_id is not null
      and c.owner_id = j.owner_id and c.connection_id = j.connection_id and c.chat_id = j.chat_id;
end $$;

revoke all on function public.tenant_ingest_with_contact(text,text,text,text,bigint,text) from public, anon, authenticated;
grant execute on function public.tenant_ingest_with_contact(text,text,text,text,bigint,text) to service_role;

notify pgrst, 'reload schema';
