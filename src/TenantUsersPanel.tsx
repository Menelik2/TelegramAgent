import { useEffect, useRef, useState } from "react";
import { Send, ShieldCheck, Users } from "lucide-react";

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
  automationEnabled: boolean;
  consentGiven: boolean;
  adminInboxAccess?: boolean;
  registeredAt: string;
  connections: number;
  readyConnections: number;
};

function TenantUsersPanel({ apiRequest }: { apiRequest: (path: string, init?: RequestInit) => Promise<Response> }) {
  const [users, setUsers] = useState<AdminTenant[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [viewOwner, setViewOwner] = useState("");
  const [threads, setThreads] = useState<Array<{ connection_id: string; chat_id: string; last_at: string }>>([]);
  const [viewChat, setViewChat] = useState("");
  const [viewConnection, setViewConnection] = useState("");
  const [supportMessages, setSupportMessages] = useState<Array<{ id: number; body: string; direction: string; created_at: string }>>([]);
  const [supportError, setSupportError] = useState("");
  const [supportLoading, setSupportLoading] = useState(false);
  const [supportDraft, setSupportDraft] = useState("");
  const [supportSending, setSupportSending] = useState(false);
  const supportRequest = useRef(0);

  const openSupport = async (ownerId: string) => {
    const requestId = ++supportRequest.current;
    setViewOwner(ownerId);
    setViewChat("");
    setViewConnection("");
    setThreads([]);
    setSupportMessages([]);
    setSupportError("");
    setSupportDraft("");
    setSupportLoading(true);
    try {
      const response = await apiRequest("/api/agent/tenant-inbox/" + encodeURIComponent(ownerId));
      const data = await readJson(response);
      if (!response.ok) throw new Error(data.error || (response.status === 403 ? "Owner has not granted admin inbox access." : "Access denied."));
      if (requestId === supportRequest.current) setThreads(Array.isArray(data.conversations) ? data.conversations : []);
    } catch (e) {
      if (requestId === supportRequest.current) setSupportError(e instanceof Error ? e.message : "Could not open support inbox.");
    } finally {
      if (requestId === supportRequest.current) setSupportLoading(false);
    }
  };

  const openThread = async (thread: { connection_id: string; chat_id: string }, ownerId = viewOwner) => {
    if (!ownerId) return;
    const requestId = ++supportRequest.current;
    setViewChat(thread.chat_id);
    setViewConnection(thread.connection_id);
    setSupportMessages([]);
    setSupportError("");
    setSupportDraft("");
    setSupportLoading(true);
    try {
      const response = await apiRequest(
        "/api/agent/tenant-inbox/" +
          encodeURIComponent(ownerId) +
          "/messages?connection=" +
          encodeURIComponent(thread.connection_id) +
          "&chat=" +
          encodeURIComponent(thread.chat_id)
      );
      const data = await readJson(response);
      if (!response.ok) throw new Error(data.error || "Access denied.");
      if (requestId === supportRequest.current) setSupportMessages(Array.isArray(data.messages) ? data.messages : []);
    } catch (e) {
      if (requestId === supportRequest.current) setSupportError(e instanceof Error ? e.message : "Could not load messages.");
    } finally {
      if (requestId === supportRequest.current) setSupportLoading(false);
    }
  };

  const sendSupportReply = async () => {
    const text = supportDraft.trim();
    if (!viewOwner || !viewChat || !viewConnection || !text || supportSending) return;
    setSupportSending(true);
    setSupportError("");
    try {
      const response = await apiRequest("/api/agent/tenant-inbox/" + encodeURIComponent(viewOwner) + "/reply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connection: viewConnection, chat: viewChat, text })
      });
      const data = await readJson(response);
      if (!response.ok) throw new Error(data.error || "Send failed.");
      setSupportDraft("");
      await openThread({ connection_id: viewConnection, chat_id: viewChat }, viewOwner);
    } catch (e) {
      setSupportError(e instanceof Error ? e.message : "Send failed.");
    } finally {
      setSupportSending(false);
    }
  };

  const closeSupport = () => {
    supportRequest.current++;
    setViewOwner("");
    setViewChat("");
    setViewConnection("");
    setThreads([]);
    setSupportMessages([]);
    setSupportError("");
    setSupportDraft("");
    setSupportLoading(false);
  };

  const loadUsers = async (nextOffset = 0) => {
    setLoading(true);
    setError("");
    try {
      const response = await apiRequest("/api/agent/tenant-users?offset=" + nextOffset);
      const data = await readJson(response);
      if (!response.ok) throw new Error(data.error || "Unable to load users.");
      if (data.enabled === false) {
        setEnabled(false);
        setUsers([]);
        setHasMore(false);
        return;
      }
      setEnabled(true);
      const page = Array.isArray(data.users) ? data.users : [];
      setUsers(nextOffset ? [...users, ...page] : page);
      setOffset(nextOffset + page.length);
      setHasMore(Boolean(data.hasMore));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load users.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadUsers(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="users-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">CONNECTED ACCOUNTS</div>
          <h1>Users</h1>
        </div>
        <button className="secondary-button" onClick={() => void loadUsers(0)} disabled={loading}>
          {loading ? "Loading…" : "Refresh"}
        </button>
      </div>

      {!enabled ? (
        <div className="panel">
          <p className="helper-text">Multi-user mode is off. Enable multi-user + Supabase tenant tables to manage connected accounts here.</p>
        </div>
      ) : null}

      {error ? (
        <div className="panel">
          <p className="helper-text" style={{ color: "#b91c1c" }}>{error}</p>
        </div>
      ) : null}

      {enabled ? (
        <div className="panel">
          {!loading && !users.length && !error ? (
            <div className="inbox-empty">
              <Users size={22} />
              <b>No connected accounts yet</b>
              <p>When people connect the bot as a Business assistant and consent, they appear here.</p>
            </div>
          ) : null}

          {users.map((user) => (
            <div className="tenant-user-row" key={user.ownerId}>
              <div className="tenant-user-main">
                <div className="tenant-user-avatar">{user.ownerId.slice(-2)}</div>
                <div>
                  <b>Owner {user.ownerId}</b>
                  <span className="helper-text" style={{ display: "block", margin: 0 }}>
                    {user.connections} connection{user.connections === 1 ? "" : "s"} · {user.readyConnections} ready
                    {user.registeredAt ? " · " + new Date(user.registeredAt).toLocaleDateString() : ""}
                  </span>
                </div>
              </div>
              <div className="tenant-user-status">
                <span className={user.automationEnabled ? "permission-chip enabled" : "permission-chip"}>
                  {user.automationEnabled ? "Automation on" : "Paused"}
                </span>
                <span className={user.consentGiven ? "permission-chip enabled" : "permission-chip"}>
                  {user.consentGiven ? "Consented" : "No consent"}
                </span>
                <span className={user.adminInboxAccess ? "permission-chip enabled" : "permission-chip"}>
                  {user.adminInboxAccess ? "Inbox access on" : "Inbox access off"}
                </span>
                <button
                  className="secondary-button compact"
                  disabled={supportLoading || !user.adminInboxAccess}
                  title={user.adminInboxAccess ? "Open private inbox" : "Owner must enable support inbox access"}
                  onClick={() => void openSupport(user.ownerId)}
                >
                  View & reply
                </button>
              </div>
            </div>
          ))}

          {hasMore ? (
            <button className="secondary-button" style={{ marginTop: 12 }} disabled={loading} onClick={() => void loadUsers(offset)}>
              {loading ? "Loading…" : "Load more"}
            </button>
          ) : null}
        </div>
      ) : null}

      {viewOwner ? (
        <section className="panel" style={{ marginTop: 16 }}>
          <div className="page-heading" style={{ marginBottom: 12 }}>
            <div>
              <div className="eyebrow">SUPPORT INBOX</div>
              <h2 style={{ margin: 0, fontSize: 18 }}>Owner {viewOwner}</h2>
            </div>
            <button className="secondary-button compact" onClick={closeSupport}>Close</button>
          </div>

          {supportError ? <p className="helper-text" style={{ color: "#b91c1c" }}>{supportError}</p> : null}
          {supportLoading && !threads.length && !viewChat ? <p className="helper-text">Loading threads…</p> : null}

          <div className="filter-row" style={{ flexWrap: "wrap", border: 0, padding: "0 0 12px" }}>
            {threads.map((thread) => {
              const label = /^[0-9-]+$/.test(thread.chat_id)
                ? "User · " + thread.chat_id.slice(-4)
                : thread.chat_id;
              const when = thread.last_at
                ? new Date(thread.last_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
                : "";
              return (
              <button
                type="button"
                className={
                  "secondary-button compact" +
                  (viewChat === thread.chat_id && viewConnection === thread.connection_id ? " running" : "")
                }
                key={thread.connection_id + "~" + thread.chat_id}
                onClick={() => void openThread(thread)}
                title={"Chat " + thread.chat_id}
              >
                {label}{when ? " · " + when : ""}
              </button>
              );
            })}
          </div>

          {!supportLoading && !supportError && threads.length === 0 ? (
            <div className="inbox-empty">
              <b>No stored conversations</b>
              <p>When this account receives messages, threads will appear here.</p>
            </div>
          ) : null}

          {viewChat ? (
            <>
              <div className="support-messages message-stream">
                {supportMessages.length === 0 && !supportLoading ? (
                  <p className="helper-text">No messages in this thread yet.</p>
                ) : null}
                {supportMessages.map((message) => (
                  <div className={"message-row " + (message.direction === "outgoing" ? "outgoing" : "")} key={message.id}>
                    <div className={"bubble " + (message.direction === "outgoing" ? "bubble-ai" : "bubble-them")}>
                      {message.body}
                      <time>{new Date(message.created_at).toLocaleString()}</time>
                    </div>
                  </div>
                ))}
              </div>
              <div className="reply-box">
                <label className="field-label" htmlFor="support-reply-input">
                  Reply as support
                </label>
                <textarea
                  id="support-reply-input"
                  value={supportDraft}
                  onChange={(e) => setSupportDraft(e.target.value)}
                  placeholder={"Reply in chat " + viewChat + "…"}
                  rows={3}
                  maxLength={4096}
                  disabled={supportSending || supportLoading}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void sendSupportReply();
                    }
                  }}
                />
                <div className="reply-tools">
                  <span className="helper-text" style={{ margin: 0 }}>
                    Enter to send · Shift+Enter for new line
                  </span>
                  <button
                    className="send-button"
                    onClick={() => void sendSupportReply()}
                    disabled={!supportDraft.trim() || supportSending || supportLoading}
                    aria-label="Send support reply"
                  >
                    <Send size={16} aria-hidden />
                    {supportSending ? "Sending…" : "Send"}
                  </button>
                </div>
              </div>
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

export default TenantUsersPanel;
