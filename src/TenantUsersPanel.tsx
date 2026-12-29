import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Inbox, LockKeyhole, MessageSquare, ShieldCheck, Users } from "lucide-react";

async function readJson(response: Response): Promise<Record<string, any>> {
  const raw = await response.text();
  if (!raw.trim()) {
    if (!response.ok) throw new Error(`API request failed (${response.status} ${response.statusText}). The server returned an empty response.`);
    throw new Error("The server returned an empty response instead of JSON.");
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, any>;
    throw new Error("Unexpected JSON format.");
  } catch (error) {
    if (error instanceof Error && (error.message.includes("empty response") || error.message.includes("Unexpected"))) throw error;
    throw new Error(`API returned invalid JSON (HTTP ${response.status}).`);
  }
}

type AdminTenant = {
  ownerId: string;
  ownerLabel?: string | null;
  automationEnabled: boolean;
  consentGiven: boolean;
  adminInboxAccess?: boolean;
  registeredAt: string;
  connections: number;
  readyConnections: number;
};

function TenantUsersPanel({ apiRequest, sharedOnly = false, ownerOnly = false }: { sharedOnly?: boolean; ownerOnly?: boolean; apiRequest: (path: string, init?: RequestInit) => Promise<Response> }) {
  const [users, setUsers] = useState<AdminTenant[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [viewOwner, setViewOwner] = useState("");
  const [threads, setThreads] = useState<Array<{ connection_id: string; chat_id: string; last_at: string; contact_label?: string | null; ai_allowed?: boolean | null }>>([]);
  const [viewChat, setViewChat] = useState("");
  const [viewConnection, setViewConnection] = useState("");
  const [supportMessages, setSupportMessages] = useState<Array<{ id: number; body: string; direction: string; created_at: string }>>([]);
  const [supportError, setSupportError] = useState("");
  const [supportLoading, setSupportLoading] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [ownerBusy, setOwnerBusy] = useState(false);
  const [ownerNotice, setOwnerNotice] = useState("");
  const ownerPending = useRef(false);
  const inboxHeading = useRef<HTMLHeadingElement>(null);
  const inboxTrigger = useRef<HTMLButtonElement | null>(null);
  const supportRequest = useRef(0);
  const [threadOffset, setThreadOffset] = useState<number | null>(null);
  const [before, setBefore] = useState<string | null>(null);
  const stream = useRef<HTMLDivElement>(null);
  const previousHeight = useRef(0);

  useLayoutEffect(() => {
    const node = stream.current;
    if (node) node.scrollTop = node.scrollHeight - previousHeight.current;
    previousHeight.current = 0;
  }, [supportMessages]);

  const ownerLabel = users.find(user => user.ownerId === viewOwner)?.ownerLabel || (viewOwner === "457983864" ? "Owner inbox" : "Telegram ID " + viewOwner);
  const selectedThread = threads.find(thread => thread.chat_id === viewChat && thread.connection_id === viewConnection);

  const openSupport = async (ownerId: string, offset = 0) => {
    const requestId = ++supportRequest.current;
    if (!offset) {
      setThreadOffset(null);
      setOwnerNotice("");
      setViewOwner(ownerId);
      setViewChat("");
      setViewConnection("");
      setThreads([]);
      setSupportMessages([]);
    }
    setSupportError("");
    setSupportLoading(true);
    try {
      const response = await apiRequest("/api/agent/tenant-inbox/" + encodeURIComponent(ownerId) + (offset ? "?offset=" + offset : ""));
      const data = await readJson(response);
      if (requestId !== supportRequest.current) return;
      if (response.status === 401 || response.status === 403) {
        setThreads([]);
        setSupportMessages([]);
        setThreadOffset(null);
        setBefore(null);
      }
      if (!response.ok) throw new Error(data.error || "Access denied.");
      setThreadOffset(data.nextOffset ?? null);
      setThreads(previous => {
        const all: typeof previous = offset ? [...previous, ...(data.conversations || [])] : data.conversations || [];
        return Array.from(new Map(all.map(item =>
          [item.connection_id + "~" + item.chat_id, item] as const)).values());
      });
    } catch (e) {
      if (requestId === supportRequest.current) setSupportError(e instanceof Error ? e.message : "Could not open support inbox.");
    } finally {
      if (requestId === supportRequest.current) setSupportLoading(false);
    }
  };

  const openThread = async (thread: { connection_id: string; chat_id: string }, ownerId = viewOwner, cursor = "", keepNotice = false) => {
    if (!ownerId) {
      setSupportError("Select an account first.");
      return;
    }
    const requestId = ++supportRequest.current;
    if (!keepNotice) setOwnerNotice("");
    setViewChat(thread.chat_id);
    setViewConnection(thread.connection_id);
    if (!cursor) {
      setBefore(null);
      setSupportMessages([]);
    }
    setSupportError("");
    setSupportLoading(true);
    try {
      const response = await apiRequest(
        "/api/agent/tenant-inbox/" +
          encodeURIComponent(ownerId) +
          "/messages?connection=" +
          encodeURIComponent(thread.connection_id) +
          "&chat=" +
          encodeURIComponent(thread.chat_id) + (cursor ? "&before=" + encodeURIComponent(cursor) : "")
      );
      const data = await readJson(response);
      if (requestId !== supportRequest.current) return;
      if (response.status === 401 || response.status === 403) {
        setThreads([]);
        setSupportMessages([]);
        setThreadOffset(null);
        setBefore(null);
      }
      if (!response.ok) throw new Error(data.error || "Access denied.");
      setBefore(data.nextBefore ?? null);
      previousHeight.current = cursor ? stream.current?.scrollHeight || 0 : 0;
      setSupportMessages(previous => cursor ? [...data.messages, ...previous] : data.messages || []);
    } catch (e) {
      if (requestId === supportRequest.current) setSupportError(e instanceof Error ? e.message : "Could not open messages.");
    } finally {
      if (requestId === supportRequest.current) setSupportLoading(false);
    }
  };

  useEffect(() => {
    if (viewOwner) inboxHeading.current?.focus();
  }, [viewOwner]);

  const changeOwner = async (action: "reply" | "ai") => {
    if (!selectedThread || ownerPending.current || supportLoading) return;
    const thread = selectedThread;
    const key = thread.connection_id + "~" + thread.chat_id;
    const text = (drafts[key] || "").trim();
    if (action === "reply" && !text) return;
    ownerPending.current = true;
    setOwnerBusy(true);
    setOwnerNotice("");
    try {
      const allowed = !thread.ai_allowed;
      const response = await apiRequest("/api/agent/tenant-inbox/457983864/" + action, {
        method: action === "reply" ? "POST" : "PUT", headers: {"Content-Type":"application/json"},
        body: JSON.stringify({connection:thread.connection_id,chat:thread.chat_id,...(action === "reply" ? {text} : {allowed})})
      });
      const result = await readJson(response).catch(error => {
        if (action === "reply") throw new TypeError("Missing delivery receipt");
        throw error;
      });
      if (!response.ok) throw new Error(result.error || "Request failed.");
      if (action === "reply") {
        if (result.sent !== true) throw new Error("Delivery could not be confirmed. Check Telegram before retrying.");
        setDrafts(current => current[key]?.trim() === text ? {...current,[key]:""} : current);
        setOwnerNotice(result.stored === false ? "Reply sent, but its stored copy could not be saved." : "Reply sent.");
        await openThread(thread, "457983864", "", true);
      } else {
        if (result.allowed !== allowed || result.chat !== thread.chat_id || result.connection !== thread.connection_id) throw new Error("The setting could not be confirmed. Refresh the inbox.");
        setThreads(current => current.map(item => item.chat_id === thread.chat_id && item.connection_id === thread.connection_id ? {...item,ai_allowed:allowed} : item));
        setOwnerNotice(allowed ? "Automatic replies enabled for this chat." : "Automatic replies paused for this chat.");
      }
    } catch (cause) {
      setOwnerNotice(action === "reply" && cause instanceof TypeError
        ? "Delivery could not be confirmed. Check Telegram before retrying."
        : cause instanceof Error ? cause.message : "Request failed.");
    } finally { ownerPending.current = false; setOwnerBusy(false); }
  };

  const closeSupport = () => {
    inboxTrigger.current?.focus();
    ++supportRequest.current;
    setSupportLoading(false);
    setViewOwner("");
    setViewChat("");
    setViewConnection("");
    setThreads([]);
    setSupportMessages([]);
    setSupportError("");
  };

  useEffect(() => {
    if (viewOwner && viewOwner !== "457983864" && !users.some(user => user.ownerId === viewOwner && user.adminInboxAccess)) {
      closeSupport();
    }
  }, [users, viewOwner]);

  const load = async (nextOffset = 0) => {
    const supportAtStart = supportRequest.current;
    setLoading(true);
    setError("");
    try {
      const response = await apiRequest("/api/agent/tenant-users?offset=" + nextOffset + (sharedOnly ? "&shared=1" : ""));
      const data = await readJson(response);
      if (!response.ok) throw new Error(data.error || "Unable to load users.");
      setEnabled(data.enabled !== false);
      setUsers((previous) => (nextOffset ? [...previous, ...(data.users || [])] : data.users || []));
      setHasMore(data.hasMore === true);
      setOffset(Number(data.nextOffset || 0));
      if (nextOffset === 0 && viewOwner && supportAtStart === supportRequest.current &&
          (viewOwner === "457983864" || data.users?.some((user: AdminTenant) => user.ownerId === viewOwner && user.adminInboxAccess))) {
        if (viewChat) await openThread({ chat_id: viewChat, connection_id: viewConnection }, viewOwner);
        else await openSupport(viewOwner);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load users.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (ownerOnly) void openSupport("457983864");
    else void load();
  }, []);

  return (
    <div className="tenant-users-page">
      {!ownerOnly && <div className="page-heading">
        <div>
          <div className="eyebrow">Administrator</div>
          <h1>{sharedOnly ? "Shared inboxes" : "Connected users"}</h1>
          <p>{sharedOnly ? "Choose an account to read its shared conversations." : "Review connected accounts and open stored inbox copies shared by their owners."}</p>
        </div>
        <button className="secondary-button" onClick={() => void load(0)} disabled={loading} aria-label="Refresh connected users">
          {loading ? "Loading…" : "Refresh"}
        </button>
      </div>}

      {!enabled ? (
        <div className="notice-card" role="status">
          <ShieldCheck size={18} aria-hidden />
          <div>
            <b>Multi-user mode is disabled</b>
            <p>Enable MULTI_USER_ENABLED=true on the server to list connected accounts.</p>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="notice-card" role="alert">
          <ShieldCheck size={18} aria-hidden />
          <div>
            <b>Unable to load users</b>
            <p>{error}</p>
          </div>
        </div>
      ) : null}

      {viewOwner && (
        <section className="panel support-inbox-panel" aria-label={`Stored inbox for ${ownerLabel}`}>
          <header className="support-inbox-header">
            <div>
              <h2 tabIndex={-1} ref={inboxHeading}>Stored inbox</h2>
              <p>{ownerLabel}</p>
            </div>
            {!ownerOnly && <span className="support-read-only"><LockKeyhole size={14} aria-hidden /> Read-only · Access logged</span>}
            {ownerOnly
              ? <button className="secondary-button compact" disabled={ownerBusy || supportLoading} onClick={() => viewChat ? void openThread({chat_id:viewChat, connection_id:viewConnection}) : void openSupport("457983864")}>Refresh</button>
              : <button className="secondary-button compact" onClick={closeSupport}><ArrowLeft size={15} aria-hidden /> Back to accounts</button>}
          </header>
          <div className="support-inbox-layout" data-thread-open={Boolean(viewChat)}>
            <nav className="support-threads" aria-label="Conversations">
              <h3>Conversations</h3>
              {threads.map((thread) => {
                const selected = viewChat === thread.chat_id && viewConnection === thread.connection_id;
                return (
                  <button className="support-thread" aria-current={selected || undefined}
                    key={thread.connection_id + "~" + thread.chat_id} disabled={ownerBusy} onClick={() => void openThread(thread)}>
                    <MessageSquare size={16} aria-hidden />
                    <span><b>{thread.contact_label || "Chat " + thread.chat_id}</b><small>{new Date(thread.last_at).toLocaleDateString()}</small></span>
                  </button>
                );
              })}
              {threadOffset !== null && <button className="secondary-button compact" disabled={ownerBusy || supportLoading}
                onClick={() => void openSupport(viewOwner, threadOffset)}>Load more conversations</button>}
              {!threads.length && !supportLoading && !supportError && (
                <p className="support-placeholder">No stored conversations.</p>
              )}
            </nav>
            <div className="support-content" aria-busy={supportLoading}>
              {viewChat && (
                <div className="support-chat-heading">
                  <button className="secondary-button compact support-back" disabled={ownerBusy} onClick={() => {
                    ++supportRequest.current;
                    setViewChat("");
                    setViewConnection("");
                    setSupportMessages([]);
                    setSupportError("");
                    setSupportLoading(false);
                  }}><ArrowLeft size={15} aria-hidden /> Conversations</button>
                  <h3>{selectedThread?.contact_label || "Chat " + viewChat}</h3>
                  {ownerOnly && <button className="secondary-button compact" disabled={ownerBusy || supportLoading || selectedThread?.ai_allowed == null} onClick={() => void changeOwner("ai")}>{selectedThread?.ai_allowed ? "Pause AI" : "Allow AI"}</button>}
                </div>
              )}
              {supportLoading && !supportMessages.length ? (
                <p role="status" className="support-placeholder">Loading {viewChat ? "messages" : "conversations"}…</p>
              ) : supportError ? (
                <div className="support-placeholder" role="alert">
                  <p>{supportError}</p>
                  <button className="secondary-button compact" onClick={() => void (viewChat
                    ? openThread({ chat_id: viewChat, connection_id: viewConnection })
                    : openSupport(viewOwner))}>Retry</button>
                </div>
              ) : viewChat && supportMessages.length ? (
                <div ref={stream} className="message-stream support-messages" tabIndex={0} aria-label="Stored messages">
                  {before && <button className="secondary-button compact" disabled={ownerBusy || supportLoading}
                    onClick={() => void openThread({chat_id:viewChat, connection_id:viewConnection}, viewOwner, before)}>
                    {supportLoading ? "Loading…" : "Load older messages"}
                  </button>}
                  {supportMessages.map((message) => (
                    <div className={`message-row ${message.direction === "outgoing" ? "outgoing" : ""}`} key={message.id}>
                      <div className={`bubble ${message.direction === "outgoing" ? "bubble-ai" : "bubble-them"}`}>
                        <b>{message.direction === "outgoing" ? "Outgoing" : "Incoming"}</b>
                        <div>{message.body}</div>
                        <time dateTime={message.created_at}>{new Date(message.created_at).toLocaleString()}</time>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="support-placeholder">
                  <Inbox size={24} aria-hidden />
                  <p>{viewChat ? "No stored messages in this conversation." : threads.length ? "Select a conversation to read its stored messages." : "Stored messages will appear here when available."}</p>
                </div>
              )}
              {ownerOnly && viewChat && <>
                {ownerNotice && <p role="status">{ownerNotice}</p>}
                <form className="owner-composer" onSubmit={event => { event.preventDefault(); void changeOwner("reply"); }}>
                  <label htmlFor="owner-inbox-reply">Manual reply</label>
                  <textarea id="owner-inbox-reply" className="form-control" maxLength={4096} disabled={ownerBusy} value={drafts[viewConnection + "~" + viewChat] || ""} onChange={event => setDrafts(current => ({...current,[viewConnection + "~" + viewChat]:event.target.value}))} />
                  <button className="primary-button compact" type="submit" disabled={ownerBusy || supportLoading || Boolean(supportError) || !(drafts[viewConnection + "~" + viewChat] || "").trim()}>{ownerBusy ? "Saving…" : "Send reply"}</button>
                </form>
              </>}
            </div>
          </div>
        </section>
      )}

      {!ownerOnly && <div className="panel tenant-users-list">
        <div className="section-head" style={{ padding: "16px 16px 0" }}>
          <h3>
            {sharedOnly ? "Accounts with inbox access" : "Registered accounts"} ({sharedOnly ? users.filter(user => user.ownerId !== "457983864").length : users.length}
            {hasMore ? "+" : ""})
          </h3>
          <span className="helper-text" style={{ margin: 0 }}>
            Private inbox requires owner support permission
          </span>
        </div>

        {!loading && !(sharedOnly ? users.filter(user => user.ownerId !== "457983864").length : users.length) && !error ? (
          <div className="empty-state">
            <b>{sharedOnly ? "No shared inboxes yet" : "No accounts yet"}</b>
            <p>{sharedOnly ? "Accounts appear here when their owners allow administrator access in their dashboard settings." : "When multi-user accounts connect through the bot, they appear here."}</p>
          </div>
        ) : null}

        {users.filter(user => !sharedOnly || user.ownerId !== "457983864").map((user) => (
          <div className="tenant-user-row" key={user.ownerId}>
            <div className="tenant-user-avatar" aria-hidden>
              <Users size={18} />
            </div>
            <div className="tenant-user-details">
              <b>{user.ownerLabel || `Telegram ID ${user.ownerId}`}</b>
              <span>Registered {user.registeredAt ? new Date(user.registeredAt).toLocaleDateString() : "—"}</span>
            </div>
            <div className="tenant-user-status">
              <span className={user.automationEnabled ? "permission-chip enabled" : "permission-chip"}>
                {user.automationEnabled ? "Auto-replies on" : "Paused"}
              </span>
              <span>
                {user.readyConnections}/{user.connections} ready
              </span>
              <span>{user.consentGiven ? "Consent recorded" : "Consent pending"}</span>
              <span className={user.adminInboxAccess ? "permission-chip enabled" : "permission-chip"}>
                {user.adminInboxAccess ? "Inbox access on" : "Inbox access off"}
              </span>
              <button
                className="secondary-button compact"
                disabled={!user.adminInboxAccess}
                title={user.adminInboxAccess ? "Open private inbox" : "Owner must enable support inbox access"}
                onClick={(event) => {
                  inboxTrigger.current = event.currentTarget;
                  void openSupport(user.ownerId);
                }}
              >
                View inbox
              </button>
            </div>
          </div>
        ))}

        {hasMore ? (
          <div style={{ padding: 16 }}>
            <button className="secondary-button" disabled={loading} onClick={() => void load(offset)}>
              {loading ? "Loading…" : "Load more users"}
            </button>
          </div>
        ) : null}
      </div>}
    </div>
  );
}

export default TenantUsersPanel;
