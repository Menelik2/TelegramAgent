import type { AgentPreferences, AgentContact, AgentMemory } from './profile-types.js';
const base = process.env.SUPABASE_URL?.replace(/\/$/, '');
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
function configured() { return Boolean(base && key); }
let automationFallback = false;

/** Persist automation state because Vercel functions may be cold-started or run concurrently. */
export async function getAutomationEnabled(): Promise<boolean> {
  if (!configured()) return automationFallback;
  const r = await request('agent_preferences?select=automation_enabled&id=eq.1&limit=1');
  if (!r.ok) throw new Error('Automation state could not be loaded. Apply the latest Supabase migrations.');
  const rows = await r.json() as Array<{ automation_enabled?: boolean }>;
  return rows[0]?.automation_enabled === true;
}

export async function setAutomationEnabled(enabled: boolean): Promise<void> {
  if (!configured()) {
    automationFallback = enabled;
    return;
  }
  const r = await request('agent_preferences?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ id: 1, automation_enabled: enabled, updated_at: new Date().toISOString() })
  });
  if (!r.ok) throw new Error('Automation state could not be saved. Apply the latest Supabase migrations.');
  automationFallback = enabled;
}
async function request(path: string, init: RequestInit = {}) {
  if (!base || !key) throw new Error('Supabase persistence is not configured.');
  return fetch(`${base}/rest/v1/${path}`, { ...init, headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers || {}) } });
}
export function isProfileStoreConfigured() { return configured(); }
export async function listContacts(): Promise<AgentContact[]> {
  if (!configured()) return [];
  const r = await request('agent_contacts?select=sender_id,enabled,note,updated_at&order=updated_at.desc');
  if (!r.ok) throw new Error('Contact permissions could not be loaded.');
  return (await r.json() as any[]).map(x => ({ senderId: String(x.sender_id), enabled: Boolean(x.enabled), note: String(x.note || ''), updatedAt: String(x.updated_at) }));
}
export async function setContact(c: Pick<AgentContact, "senderId" | "enabled"> & { note?: string }): Promise<void> {
  const r = await request('agent_contacts?on_conflict=sender_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ sender_id: c.senderId, enabled: c.enabled, note: c.note?.slice(0, 200), updated_at: new Date().toISOString() }) });
  if (!r.ok) throw new Error('Contact permission could not be saved.');
}
export async function updateContactNote(senderId: string, note: string): Promise<void> {
  const r = await request(`agent_contacts?sender_id=eq.${encodeURIComponent(senderId)}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ note: note.slice(0, 200), updated_at: new Date().toISOString() })
  });
  if (!r.ok) throw new Error("Contact preference could not be updated.");
}
export async function listMemories(before?: number): Promise<AgentMemory[]> {
  if (!configured()) return [];
  const r = await request(`agent_memories?select=id,memory,category,enabled,created_at&order=id.desc&limit=101${before === undefined ? '' : '&id=lt.' + before}`);
  if (!r.ok) throw new Error('AI memories could not be loaded.');
  return (await r.json() as any[]).map(x => ({ id: Number(x.id), memory: String(x.memory || ''), category: String(x.category || 'preference'), enabled: Boolean(x.enabled), createdAt: String(x.created_at || '') }));
}
export async function addMemory(memory: string, category = 'preference') {
  const r = await request('agent_memories', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ memory: memory.slice(0, 1000), category: category.slice(0, 64), enabled: true }) });
  if (!r.ok) throw new Error('AI memory could not be saved.');
}
export async function updateMemory(id: number, changes: Partial<Pick<AgentMemory, "memory" | "enabled">>): Promise<boolean> {
  const r = await request(`agent_memories?id=eq.${id}&select=id`, {
    method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(changes)
  });
  if (!r.ok) throw new Error('AI memory could not be updated.');
  return (await r.json() as Array<{ id: number }>).length === 1;
}
export async function deleteMemory(id: number) {
  const r = await request(`agent_memories?id=eq.${id}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
  if (!r.ok) throw new Error('AI memory could not be deleted.');
}
export async function getPreferences(): Promise<AgentPreferences> {
  const fallback: AgentPreferences = { tone: 'warm, attentive, naturally affectionate when welcome, playful when appropriate', language: 'match the sender; English message → English reply; Amharic → Amharic', replyLength: 'concise', memoryEnabled: true };
  if (!configured()) return fallback;
  const r = await request('agent_preferences?select=tone,language,reply_length,memory_enabled&id=eq.1&limit=1');
  if (!r.ok) throw new Error('Agent preferences could not be loaded.');
  const x = (await r.json() as any[])[0];
  return x ? { tone: String(x.tone || fallback.tone), language: String(x.language || fallback.language), replyLength: String(x.reply_length || fallback.replyLength), memoryEnabled: x.memory_enabled !== false } : fallback;
}
export async function savePreferences(p: AgentPreferences) {
  const r = await request('agent_preferences?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ id: 1, tone: p.tone.slice(0, 100), language: p.language.slice(0, 100), reply_length: p.replyLength.slice(0, 40), memory_enabled: p.memoryEnabled, updated_at: new Date().toISOString() }) });
  if (!r.ok) throw new Error('Agent preferences could not be saved.');
}
export async function getEnabledMemories(): Promise<string[]> {
  if (!configured()) return [];
  const r = await request('agent_memories?select=memory&enabled=eq.true&order=created_at.desc&limit=30');
  if (!r.ok) throw new Error('AI memories could not be loaded.');
  return (await r.json() as any[]).map(x => String(x.memory).slice(0, 1000));
}


/** The environment variable seeds the list until the owner saves dashboard settings. */
export function environmentOwnerIds(): string[] {
  return [...new Set((process.env.TELEGRAM_OWNER_USER_IDS || "").split(/[\s,;]+/).map(s => s.trim()).filter(s => /^[1-9]\d{0,19}$/.test(s)))];
}
export async function getOwnerUserIds(): Promise<string[]> {
  const fallback = environmentOwnerIds();
  if (!configured()) return fallback;
  const r = await request('agent_owner_settings?select=owner_user_ids&id=eq.1&limit=1');
  if (!r.ok) throw new Error('Owner settings unavailable. Apply migration 20261103000000_owner_settings.sql.');
  const rows = await r.json() as Array<{owner_user_ids?: string[]}>;
  return rows.length ? (rows[0].owner_user_ids || []) : fallback;
}
export async function saveOwnerUserIds(ids: string[]): Promise<void> {
  if (!configured()) throw new Error('Supabase must be configured to save owner IDs.');
  const r = await request('agent_owner_settings?on_conflict=id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ id: 1, owner_user_ids: ids, updated_at: new Date().toISOString() })
  });
  if (!r.ok) throw new Error('Owner IDs could not be saved. Apply the owner settings migration.');
}
