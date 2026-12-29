import { checkOperationDeadline, operationSignal } from "./operation-deadline.js";
export type TenantAccount = { owner_id: string; enabled: boolean; consent_at: string | null; tone: string; language: string };
export type TenantConnection = { id: string; owner_id: string; enabled: boolean; can_reply: boolean };
export type TenantMessage = { id: number; owner_id: string; connection_id: string; chat_id: string; body: string; ai_generated?: boolean; direction: "incoming" | "outgoing"; created_at: string };
export type TenantJob = { update_id: string; owner_id: string; connection_id: string; chat_id: string; message_id: number | null; status: string };
export const eq = (value: string) => "eq." + encodeURIComponent(value);
export class TenantStorageError extends Error {
  constructor(readonly resource: string, readonly status: number, readonly databaseCode?: string) {
    super("Multi-user storage unavailable. Check the migration and connection.");
  }
}
export class TenantSchemaError extends Error {
  readonly code = "tenant_schema_required";
  constructor(readonly migration: string, readonly databaseCode?: string) {
    super(`Your inbox database needs an update. Ask the operator to apply ${migration} in Supabase, then try again.`);
  }
}
function schemaMigration(path: string, code: string): string {
  if (path.includes("auto_send_since") || path.includes("ai_generated") || path.startsWith("rpc/tenant_set_auto_send") || path.startsWith("rpc/tenant_claim_auto_send") || path.startsWith("rpc/tenant_complete_auto_send")) return "20261208000000_tenant_auto_send.sql";
  if (path.startsWith("tenant_accounts?") && path.includes("admin_inbox_access") && ["42703", "PGRST204"].includes(code)) {
    return "20261105000000_admin_inbox_consent.sql";
  }
  if (path.startsWith("rpc/tenant_ingest_with_contact")) return "20261207010000_tenant_contact_labels.sql";
  if (path.startsWith("tenant_messages?select=ai_draft") || path.startsWith("rpc/tenant_save_reply_draft")) return "20261207000000_tenant_reply_drafts.sql";
  if (path.startsWith("tenant_ai_credentials")) return "20261105000000_tenant_ai_credentials.sql";
  if (path.startsWith("rpc/tenant_set_chat_ai") || path.startsWith("rpc/tenant_prepare_ai_reply") ||
      code === "42703" || code === "PGRST204") return "20261105010000_tenant_chat_ai.sql";
  return "20261104010000_multi_user_agent.sql";
}
export async function tenantDb<T>(path: string, method = "GET", body?: unknown, prefer = "return=representation"): Promise<T> {
  checkOperationDeadline();
  const url = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Multi-user storage is not configured.");
  const response = await fetch(url + "/rest/v1/" + path, {
    method, signal: operationSignal(15000),
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: prefer },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => ({})) as { code?: string };
    // Keep database details and values private. Only recognized schema errors
    // become actionable setup errors. Auth, network and write failures stay errors.
    if (["PGRST202", "PGRST204", "PGRST205", "42703", "42P01", "42883"].includes(failure.code || "")) {
      throw new TenantSchemaError(schemaMigration(path, failure.code!), failure.code);
    }
    const resource = path.split("?")[0];
    throw new TenantStorageError(/^(rpc\/)?tenant_[a-z_]+$/.test(resource) ? resource : "tenant_storage",
      response.status, /^(?:[A-Z0-9]{5}|PGRST[0-9]{3})$/.test(failure.code || "") ? failure.code : undefined);
  }
  const text = await response.text();
  return (text ? JSON.parse(text) : null) as T;
}
export async function tenantAccount(owner: string, registerIfMissing = false): Promise<TenantAccount> {
  const rows = await tenantDb<TenantAccount[]>("tenant_accounts?owner_id=" + eq(owner));
  if (!rows[0] && registerIfMissing) {
    await tenantDb("rpc/tenant_register", "POST", { p_owner: owner });
    return tenantAccount(owner);
  }
  if (!rows[0]) throw new Error("Connect your account and send /start to the bot first.");
  return rows[0];
}
export function tenantDailyReplyLimit(): number {
  const raw = Number(process.env.TENANT_DAILY_REPLY_LIMIT || 100);
  return Number.isSafeInteger(raw) ? Math.max(1, Math.min(10000, raw)) : 100;
}
export async function tenantBudget(owner: string): Promise<boolean> {
  return tenantDb<boolean>("rpc/tenant_budget", "POST", { p_owner: owner, p_limit: tenantDailyReplyLimit() });
}
export async function tenantAiHistory(job: TenantJob): Promise<TenantMessage[]> {
  return tenantDb<TenantMessage[]>(`tenant_messages?owner_id=${eq(job.owner_id)}&connection_id=${eq(job.connection_id)}&chat_id=${eq(job.chat_id)}&ai_context=eq.true&id=lt.${job.message_id}&order=created_at.desc,id.desc&limit=20`);
}
export async function tenantFinish(job: TenantJob, status: string): Promise<void> {
  await tenantDb("tenant_jobs?owner_id=" + eq(job.owner_id) + "&update_id=" + eq(job.update_id) + "&status=eq.processing", "PATCH", { status });
}

/** Check both generations of reply storage without fetching private rows. */
export function requireTenantDraftStorage(): Promise<unknown> {
  return Promise.all([
    tenantDb("tenant_messages?select=ai_draft&id=is.null&limit=1"),
    tenantDb("tenant_messages?select=ai_generated&id=is.null&limit=1"),
    tenantDb("tenant_conversations?select=auto_send_since&owner_id=is.null&limit=1")
  ]);
}
