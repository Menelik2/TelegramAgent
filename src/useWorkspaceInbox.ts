import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type InboxMessage = { id: string; from: "them" | "ai"; text: string; time: string };
export type InboxContact = { id: string; senderId?: string; name: string; handle: string; initials: string; color: string; last: string; time: string; allowed: boolean | null; messages: InboxMessage[] };

type State = {
  key: string; contacts: InboxContact[]; selectedId: string; drafts: Record<string, string>; live: boolean; loading: boolean; error: string; historyError: string; historyLoading: boolean; olderLoading: boolean; offset: number; hasMore: boolean;
  sending: boolean; cleaning: boolean; permissionPending: string[]; revision: number;
  cleanupResult: { role: "alert" | "status"; text: string } | null;
  multiUser: boolean;
};
const empty = (key: string): State => ({ key, contacts: [], selectedId: "", drafts: {}, live: false, loading: false, error: "", historyError: "", historyLoading: false, olderLoading: false, offset: 0, hasMore: false, sending: false, cleaning: false, permissionPending: [], revision: 0, cleanupResult: null, multiUser: false });

function mapMessages(rows: Array<Record<string, any>>): InboxMessage[] {
  return rows.map(m => ({ id: String(m.id ?? `${m.direction}:${m.createdAt}:${m.text}`), from: m.direction === "outgoing" ? "ai" : "them", text: String(m.text || ""), time: m.createdAt ? new Date(m.createdAt).toLocaleString() : "" }));
}
const mergeMessages = (older: InboxMessage[], newer: InboxMessage[]) => [...new Map([...older, ...newer].map(m => [m.id, m])).values()];
function errorText(e: unknown) { return e instanceof Error ? e.message : "Request failed."; }

/** All asynchronous inbox operations are bound to one credential scope and conversation. */
export function useWorkspaceInbox(token: string, base: string, active: boolean, onNotice: (message: string) => void) {
  const key = JSON.stringify([base, token]);
  const scope = useMemo(() => ({ key, alive: true, list: 0, history: 0, sending: false, cleaning: false, older: false, permissions: new Set<string>(), controllers: new Set<AbortController>() }), [key]);
  const currentScope = useRef(scope); currentScope.current = scope;
  const notice = useRef(onNotice); notice.current = onNotice;
  const [stored, setStored] = useState(() => empty(key));
  const state = stored.key === key ? stored : empty(key);
  const latest = useRef(state); latest.current = state;
  useEffect(() => { scope.alive = true; return () => { scope.alive = false; for (const controller of scope.controllers) controller.abort(); }; }, [scope]);
  const valid = useCallback(() => scope.alive && currentScope.current === scope, [scope]);
  const patch = useCallback((change: (s: State) => State) => { if (valid()) setStored(s => change(s.key === key ? s : empty(key))); }, [key, valid]);
  const request = useCallback(async (path: string, init: RequestInit = {}) => {
    const controller = new AbortController(); scope.controllers.add(controller);
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, init.method === "POST" ? 60000 : 15000);
    try {
      const response = await fetch(`${base}${path}`, { ...init, signal: controller.signal, headers: { ...init.headers, "x-dashboard-token": token } });
      let data: Record<string, any>;
      try { data = await response.json(); } catch { throw new Error(`Inbox API returned an invalid response (${response.status}). Check the API deployment.`); }
      if (!response.ok) {
        if (response.status === 401) {
          scope.list++;
          scope.history++;
          patch(() => ({ ...empty(key), error: "Dashboard authorization expired. Check your token in Settings." }));
        }
        throw new Error(data.error || `Request failed (${response.status}).`);
      }
      return data;
    } catch (error) {
      if (timedOut && init.method === "DELETE") throw new Error("Cleanup confirmation timed out. Refresh the inbox to check which conversations remain.");
      if (init.method === "POST" && (timedOut || error instanceof TypeError)) throw new Error("Reply delivery could not be confirmed. Check Telegram before retrying.");
      if (timedOut) throw new Error("Inbox request timed out. Please try again.");
      throw error;
    } finally { window.clearTimeout(timeout); scope.controllers.delete(controller); }
  }, [base, token, scope, patch, key]);

  const refresh = useCallback(async (afterCleanup = false) => {
    if (!token || (scope.cleaning && !afterCleanup)) return false;
    const tokenN = ++scope.list;
    patch(s => ({ ...s, loading: true, error: s.error && s.contacts.length ? s.error : "" }));
    try {
      const inbox = await request("/api/inbox");
      if (!valid() || tokenN !== scope.list) return false;
      if (inbox.persistent === false) throw new Error("Connect Supabase to store and load Workspace conversations.");
      patch(s => {
        const contacts: InboxContact[] = (inbox.conversations || []).map((item: Record<string, any>, i: number) => {
          const id = String(item.conversationId || item.chatId);
          const old = s.contacts.find(c => c.id === id);
          const name = item.username ? `@${item.username}` : String(item.senderName || item.chatId || "Unknown");
          const senderId = String(item.senderId || "").trim() || (/^\d{1,22}$/.test(String(item.chatId || "")) ? String(item.chatId) : "");
          return {
            id,
            senderId: senderId || undefined,
            name,
            handle: item.username && item.senderName && item.senderName !== item.username ? String(item.senderName) : `id ${senderId || item.chatId}`,
            initials: name.replace(/^@/, "").split(/\s+/).slice(0, 2).map(v => v[0]).join("").toUpperCase() || "?",
            color: ["lilac", "blue", "mint", "peach"][i % 4],
            last: item.lastMessage || "",
            time: item.lastMessageAt ? new Date(item.lastMessageAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "",
            allowed: null,
            messages: old?.messages || []
          };
        });
        return {
          ...s,
          contacts,
          selectedId: contacts.some(c => c.id === s.selectedId) ? s.selectedId : (contacts[0]?.id || ""),
          live: true,
          loading: false,
          revision: s.revision + 1,
          cleanupResult: afterCleanup && inbox.conversations?.some((c: { messageCount?: number }) => c.messageCount === 0)
            ? { role: "alert", text: "Stored messages were cleared, but empty conversation entries remain. Check the Supabase cleanup migration 20261208010000_workspace_inbox_cleanup.sql." }
            : s.cleanupResult,
          multiUser: inbox.multiUser === true,
          error: ""
        };
      });
      // Reading a thread does not require the contact permissions service.
      void request("/api/agent/contacts").then(data => {
        if (!valid() || tokenN !== scope.list) return;
        const allowed = new Map<string, boolean>((data.contacts || []).map((p: { senderId: string; enabled: boolean }) => [String(p.senderId), p.enabled]));
        patch(s => ({
          ...s,
          contacts: s.contacts.map(c => c.allowed === null ? { ...c, allowed: allowed.get(c.senderId || "") ?? false } : c)
        }));
      }).catch(() => {
        if (valid() && tokenN === scope.list) patch(s => ({ ...s, error: "Contact permissions are unavailable. Reload before changing auto-reply settings." }));
      });
      return true;
    } catch (error) {
      if (!valid() || tokenN !== scope.list) return false;
      const message = errorText(error);
      patch(s => ({ ...s, loading: false, error: message }));
      notice.current(message);
      return false;
    }
  }, [token, scope, patch, request, valid]);

  const select = useCallback((id: string) => {
    // Reselecting the open conversation must not invalidate its in-flight history request.
    if (latest.current.selectedId === id) return;
    scope.history++; scope.older = false;
    patch(s => ({ ...s, selectedId: id, offset: 0, hasMore: false, olderLoading: false, historyLoading: false, historyError: "" }));
  }, [patch, scope]);
  const setDraft = useCallback((value: string) => { patch(s => ({ ...s, drafts: { ...s.drafts, [s.selectedId]: value } })); }, [patch]);

  const loadHistory = useCallback(async (conversationId: string, offset = 0) => {
    if (!token || !conversationId || scope.cleaning) return;
    const tokenN = ++scope.history;
    patch(s => ({ ...s, historyLoading: offset === 0, olderLoading: offset > 0, historyError: "" }));
    try {
      const data = await request(`/api/inbox/${encodeURIComponent(conversationId)}/messages?offset=${offset}&limit=50`);
      if (!valid() || tokenN !== scope.history) return;
      const mapped = mapMessages(data.messages || []);
      patch(s => {
        const current = s.contacts.find(c => c.id === conversationId)?.messages || [];
        if (s.selectedId !== conversationId) return s;
        const prepend = offset > 0;
        const keepOlder = !prepend && s.offset > 0 && data.hasMore === true &&
          mapped.length > 0 && current.some(message => message.id === mapped[0].id);
        const older = keepOlder ? current.slice(0, current.findIndex(message => message.id === mapped[0].id)) : [];
        const messages = prepend ? mergeMessages(mapped, current) : [...older, ...mapped];
        return {
          ...s,
          historyLoading: false,
          olderLoading: false,
          offset: prepend ? (data.nextOffset ?? offset + mapped.length) : messages.length,
          hasMore: keepOlder && older.length ? s.hasMore : Boolean(data.hasMore),
          contacts: s.contacts.map(c => c.id === conversationId ? { ...c, messages } : c)
        };
      });
    } catch (error) {
      if (!valid() || tokenN !== scope.history) return;
      patch(s => ({ ...s, historyLoading: false, olderLoading: false, historyError: errorText(error) }));
    }
  }, [token, scope, patch, request, valid]);

  // A list refresh must also refresh the open thread; otherwise the Inbox
  // appears frozen even while new messages reach the server.
  const refreshWithHistory = useCallback(async () => {
    const ok = await refresh();
    if (ok && valid() && !scope.cleaning) {
      const id = latest.current.selectedId;
      if (id) void loadHistory(id, 0);
    }
    return ok;
  }, [refresh, loadHistory, valid, scope]);

  useEffect(() => {
    if (!token || !active) return;
    void refreshWithHistory();
    const timer = window.setInterval(() => {
      if (!latest.current.loading && !scope.sending && !scope.cleaning && !scope.older && !scope.permissions.size) void refreshWithHistory();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [token, active, refreshWithHistory, scope]);

  useEffect(() => {
    if (!token || !active || !state.selectedId || state.cleaning) return;
    void loadHistory(state.selectedId, 0);
  }, [token, active, state.selectedId, state.cleaning, loadHistory]);

  const loadOlder = useCallback(async () => {
    if (!state.selectedId || scope.older || state.olderLoading || !state.hasMore || scope.cleaning) return;
    scope.older = true;
    try { await loadHistory(state.selectedId, state.offset); }
    finally { scope.older = false; }
  }, [loadHistory, state.hasMore, state.offset, state.olderLoading, state.selectedId, scope]);

  const send = useCallback(async () => {
    const selected = latest.current.contacts.find(c => c.id === latest.current.selectedId);
    const text = (latest.current.drafts[latest.current.selectedId] || "").trim();
    if (!selected || !text || scope.sending || scope.cleaning) return;
    scope.sending = true;
    patch(s => ({ ...s, sending: true }));
    try {
      const result = await request(`/api/inbox/${encodeURIComponent(selected.id)}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text })
      });
      if (!valid()) return;
      if (result.sent !== true) throw new Error("Reply delivery could not be confirmed. Check Telegram before retrying.");
      patch(s => ({ ...s, drafts: s.drafts[selected.id]?.trim() === text ? { ...s.drafts, [selected.id]: "" } : s.drafts }));
      notice.current(result.stored === false ? "Telegram delivered your reply, but the inbox copy could not be saved." : "Reply sent.");
      if (latest.current.selectedId === selected.id) await loadHistory(selected.id, 0);
      await refresh();
    } catch (error) {
      if (valid()) {
        notice.current(errorText(error));
      }
    } finally { scope.sending = false; patch(s => ({ ...s, sending: false })); }
  }, [patch, request, valid, loadHistory, refresh, scope]);

  const toggle = useCallback(async (id: string) => {
    const contact = latest.current.contacts.find(c => c.id === id);
    const sender = contact?.senderId;
    if (!sender || contact?.allowed === null || scope.permissions.has(sender) || scope.cleaning) return;
    const enabled = !contact?.allowed;
    scope.permissions.add(sender);
    patch(s => ({ ...s, permissionPending: [...scope.permissions] }));
    try {
      await request(`/api/agent/contacts/${encodeURIComponent(sender)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled })
      });
      if (!valid()) return;
      patch(s => ({ ...s, contacts: s.contacts.map(c => c.senderId === sender ? { ...c, allowed: enabled } : c) }));
      notice.current(enabled ? "Contact allowed." : "Contact set to manual-only.");
    } catch (error) {
      if (valid()) notice.current(errorText(error));
    } finally {
      scope.permissions.delete(sender);
      patch(s => ({ ...s, permissionPending: [...scope.permissions] }));
    }
  }, [patch, request, scope, valid]);

  const clear = useCallback(async () => {
    if (!token || scope.cleaning || scope.sending || scope.permissions.size) return;
    scope.cleaning = true;
    scope.list++;
    scope.history++;
    scope.older = false;
    for (const c of scope.controllers) c.abort();
    patch(s => ({ ...s, cleaning: true, cleanupResult: null, loading: false, historyLoading: false, olderLoading: false, historyError: "" }));
    try {
      const data = await request("/api/inbox/history", {
        method: "DELETE",
        headers: { "x-confirm-inbox-cleanup": "DELETE_STORED_COPIES_ONLY" }
      });
      if (!valid()) return;
      if (data.ok !== true || !Number.isSafeInteger(data.deletedCount) || data.deletedCount < 0) {
        throw new Error("The server could not confirm cleanup. Refresh the inbox to check its contents.");
      }
      patch(s => ({
        ...s,
        cleanupResult: { role: "status", text: `Cleared ${data.deletedCount} stored workspace message ${data.deletedCount === 1 ? "copy" : "copies"}.` },
        offset: 0,
        hasMore: false,
        selectedId: "",
        drafts: {},
        contacts: [],
        revision: s.revision + 1
      }));
      await refresh(true);
    } catch (error) {
      if (valid()) patch(s => ({ ...s, cleanupResult: { role: "alert", text: errorText(error) }, revision: s.revision + 1 }));
    } finally {
      scope.cleaning = false;
      patch(s => ({ ...s, cleaning: false }));
    }
  }, [token, scope, patch, request, valid, refresh]);

  const selected = state.contacts.find(c => c.id === state.selectedId);
  return { state, selected, draft: state.drafts[state.selectedId] || "", setDraft, select, refresh: refreshWithHistory, loadOlder, send, toggle, clear };
}
