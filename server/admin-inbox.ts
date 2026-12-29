import type express from "express";
import { safeText } from "./policy.js";
import { rateLimit } from "./rate-limit.js";
import { multiUserEnabled, telegramCall, verifyTenantConnection } from "./tenant-agent.js";
import { tenantAccount, tenantBudget, tenantDb } from "./tenant-store.js";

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

/** Owner controls and read-only access to explicitly shared inboxes. */
export function registerAdminInboxRoutes(app: express.Application): void {
  app.get("/api/agent/tenant-inbox/:ownerId", rateLimit({ name: "admin-tenant-inbox", limit: 30, windowMs: 60_000 }), async (req, res) => {
    const id = req.params.ownerId;
    const offset = Number(req.query.offset ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) return res.status(400).json({ error: "Invalid inbox page." });
    if (!multiUserEnabled() || !validTenantOwner(id)) return res.status(400).json({ ok: false, error: "Invalid account." });
    try {
      if (!(await adminInboxConsent(id))) return res.status(403).json({ ok: false, error: "The account owner has not granted administrator inbox access. Ask them to enable support access in their private dashboard." });
      // Read compatible rows even on older schemas, and expose only shared thread metadata.
      const rows = await tenantDb<Array<{ connection_id: string; chat_id: string; last_at: string; contact_label?: string | null; ai_allowed?: boolean }>>(`tenant_conversations?owner_id=eq.${encodeURIComponent(id)}&order=last_at.desc,connection_id.asc,chat_id.asc&limit=51&offset=${offset}`);
      const conversations = rows.slice(0, 50).map(({ connection_id, chat_id, last_at, contact_label, ai_allowed }) => ({
        connection_id, chat_id, last_at, contact_label: contact_label || null, ...(id === dashboardOwnerInboxId ? { ai_allowed: ai_allowed ?? null } : {})
      }));
      await adminInboxAudit(id, "conversations");
      return res.json({ ok: true, conversations, nextOffset: rows.length > 50 ? offset + 50 : null, canSend: id === dashboardOwnerInboxId });
    } catch (error) {
      return res.status(503).json({ ok: false, error: error instanceof Error ? error.message : "Support inbox is unavailable. Check multi-user migrations." });
    }
  });

  app.get("/api/agent/tenant-inbox/:ownerId/messages", rateLimit({ name: "admin-tenant-messages", limit: 30, windowMs: 60_000 }), async (req, res) => {
    const id = req.params.ownerId;
    const before = String(req.query.before ?? "");
    if (before && (!/^[1-9]\d{0,18}$/.test(before) || BigInt(before) > 9223372036854775807n)) {
      return res.status(400).json({ error: "Invalid message page." });
    }
    const connection = String(req.query.connection || ""), chat = String(req.query.chat || "");
    if (!multiUserEnabled() || !validTenantOwner(id) || !connection || connection.length > 256 || !/^-?[0-9]{1,22}$/.test(chat)) {
      return res.status(400).json({ ok: false, error: "Invalid conversation." });
    }
    try {
      if (!(await adminInboxConsent(id))) return res.status(403).json({ ok: false, error: "The account owner has not granted administrator inbox access." });
      const rows = await tenantDb<Array<{ id: number; body: string; direction: string; created_at: string }>>(
        `tenant_messages?select=id,body,direction,created_at&owner_id=eq.${encodeURIComponent(id)}&connection_id=eq.${encodeURIComponent(connection)}&chat_id=eq.${encodeURIComponent(chat)}${before ? `&id=lt.${before}` : ""}&order=id.desc&limit=51`
      );
      await adminInboxAudit(id, "messages");
      const messages = rows.slice(0, 50).reverse();
      return res.json({ ok: true, messages, nextBefore: rows.length > 50 ? String(messages[0].id) : null, canSend: id === dashboardOwnerInboxId });
    } catch (error) {
      return res.status(503).json({ ok: false, error: error instanceof Error ? error.message : "Support messages are unavailable. Check the migration." });
    }
  });

  app.put("/api/agent/tenant-inbox/:ownerId/ai", async (req, res) => {
    if (!multiUserEnabled() || req.params.ownerId !== dashboardOwnerInboxId) return res.status(403).json({ error: "Owner account required." });
    const { connection, chat, allowed } = req.body || {};
    if (typeof connection !== "string" || !connection || connection.length > 256 || typeof chat !== "string" || !/^[1-9]\d{0,19}$/.test(chat) || typeof allowed !== "boolean") return res.status(400).json({ error: "Invalid conversation or setting." });
    try {
      if (allowed) {
        const account = await tenantAccount(dashboardOwnerInboxId);
        if (!account.enabled || !account.consent_at) return res.status(409).json({ error: "Enable automatic replies and consent in the owner's Telegram dashboard first." });
        if (!await verifyTenantConnection(dashboardOwnerInboxId, connection)) return res.status(403).json({ error: "Telegram reports reply access is disabled for this Business connection. In Telegram Settings → Business → Chatbots, select this bot and enable replies for this chat, then retry." });
      }
      const saved = await tenantDb<boolean>("rpc/tenant_set_chat_ai", "POST", {p_owner:dashboardOwnerInboxId,p_connection:connection,p_chat:chat,p_allowed:allowed});
      if (!saved) return res.status(404).json({ error: "Conversation not found." });
      return res.json({ok:true,connection,chat,allowed});
    } catch { return res.status(503).json({ error: "Could not confirm the reply setting. Refresh and try again." }); }
  });

  app.post("/api/agent/tenant-inbox/:ownerId/reply", rateLimit({ name: "admin-owner-reply", limit: 30, windowMs: 60_000 }), async (req, res) => {
    if (!multiUserEnabled() || req.params.ownerId !== dashboardOwnerInboxId) return res.status(403).json({ error: "Administrator inbox access is read-only." });
    const {connection, chat} = req.body || {};
    const text = safeText(req.body?.text, 4096);
    if (typeof connection !== "string" || !connection || connection.length > 256 || typeof chat !== "string" || !/^[1-9]\d{0,19}$/.test(chat) || !text) return res.status(400).json({error:"Enter a valid conversation and reply."});
    let deliveryStarted = false;
    try {
      const rows = await tenantDb<unknown[]>(`tenant_conversations?owner_id=eq.${dashboardOwnerInboxId}&connection_id=eq.${encodeURIComponent(connection)}&chat_id=eq.${encodeURIComponent(chat)}&limit=1`);
      if (!rows.length) return res.status(404).json({error:"Conversation not found."});
      if (!await verifyTenantConnection(dashboardOwnerInboxId, connection)) return res.status(403).json({error:"Telegram reports reply access is disabled for this Business connection. In Telegram Settings → Business → Chatbots, select this bot and enable replies for this chat, then retry."});
      if (!await tenantBudget(dashboardOwnerInboxId)) return res.status(429).json({error:"Daily reply budget reached."});
      deliveryStarted = true;
      const result = await telegramCall<{message_id:number}>("sendMessage",{business_connection_id:connection,chat_id:chat,text});
      let stored = true;
      try { await tenantDb("tenant_messages", "POST", {owner_id:dashboardOwnerInboxId,connection_id:connection,chat_id:chat,direction:"outgoing",body:text,telegram_id:result.message_id}); }
      catch { stored = false; }
      return res.json({ok:true,sent:true,stored});
    } catch { return res.status(503).json({error:deliveryStarted ? "Reply delivery could not be confirmed. Check Telegram before retrying." : "Could not prepare reply. Refresh and try again."}); }
  });


}
