import type express from "express";
import { rateLimit } from "./rate-limit.js";
import { multiUserEnabled } from "./tenant-agent.js";
import { tenantDb } from "./tenant-store.js";

export const dashboardOwnerInboxId = "457983864";

const validTenantOwner = (value: unknown): value is string => typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);

async function adminInboxConsent(ownerId: string): Promise<boolean> {
  if (ownerId === dashboardOwnerInboxId) return true;
  const rows = await tenantDb<Array<{ admin_inbox_access: boolean }>>(`tenant_accounts?select=admin_inbox_access&owner_id=eq.${encodeURIComponent(ownerId)}&limit=1`);
  return rows[0]?.admin_inbox_access === true;
}

async function adminInboxAudit(ownerId: string, action: string): Promise<void> {
  try { await tenantDb("tenant_admin_inbox_audit", "POST", { owner_id: ownerId, action }); } catch { /* best-effort */ }
}

/** Read-only support inbox for accounts that granted admin_inbox_access. */
export function registerAdminInboxRoutes(app: express.Application): void {
  app.get("/api/agent/tenant-inbox/:ownerId", rateLimit({ name: "admin-tenant-inbox", limit: 30, windowMs: 60_000 }), async (req, res) => {
    const id = req.params.ownerId;
    if (!multiUserEnabled() || !validTenantOwner(id)) return res.status(400).json({ ok: false, error: "Invalid account." });
    try {
      if (!(await adminInboxConsent(id))) return res.status(403).json({ ok: false, error: "The account owner has not granted administrator inbox access. Ask them to enable support access in their private dashboard." });
      // Read compatible rows even on older schemas, and expose only shared thread metadata.
      const rows = await tenantDb<Array<{ connection_id: string; chat_id: string; last_at: string; contact_label?: string | null }>>(`tenant_conversations?owner_id=eq.${encodeURIComponent(id)}&order=last_at.desc&limit=50`);
      const conversations = rows.map(({ connection_id, chat_id, last_at, contact_label }) => ({
        connection_id, chat_id, last_at, contact_label: contact_label || null
      }));
      await adminInboxAudit(id, "conversations");
      return res.json({ ok: true, conversations, canSend: false });
    } catch (error) {
      return res.status(503).json({ ok: false, error: error instanceof Error ? error.message : "Support inbox is unavailable. Check multi-user migrations." });
    }
  });

  app.get("/api/agent/tenant-inbox/:ownerId/messages", rateLimit({ name: "admin-tenant-messages", limit: 30, windowMs: 60_000 }), async (req, res) => {
    const id = req.params.ownerId;
    const connection = String(req.query.connection || ""), chat = String(req.query.chat || "");
    if (!multiUserEnabled() || !validTenantOwner(id) || !connection || connection.length > 256 || !/^-?[0-9]{1,22}$/.test(chat)) {
      return res.status(400).json({ ok: false, error: "Invalid conversation." });
    }
    try {
      if (!(await adminInboxConsent(id))) return res.status(403).json({ ok: false, error: "The account owner has not granted administrator inbox access." });
      const messages = await tenantDb<Array<{ id: number; body: string; direction: string; created_at: string }>>(
        `tenant_messages?select=id,body,direction,created_at&owner_id=eq.${encodeURIComponent(id)}&connection_id=eq.${encodeURIComponent(connection)}&chat_id=eq.${encodeURIComponent(chat)}&order=created_at.desc,id.desc&limit=50`
      );
      await adminInboxAudit(id, "messages");
      return res.json({ ok: true, messages: messages.reverse(), canSend: false });
    } catch (error) {
      return res.status(503).json({ ok: false, error: error instanceof Error ? error.message : "Support messages are unavailable. Check the migration." });
    }
  });

  app.post("/api/agent/tenant-inbox/:ownerId/reply", (_req, res) => {
    res.status(403).json({ ok: false, error: "Administrator inbox access is read-only." });
  });
}
