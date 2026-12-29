import WorkspaceInboxHeader from "./WorkspaceInboxHeader";
import MemoryPanel from "./MemoryPanel";
import { voicePresets as tones } from "../server/voice-presets";
import { useEffect, useMemo, useRef, useState } from "react";
import { useWorkspaceInbox } from "./useWorkspaceInbox";
import WebhookPanel from "./WebhookPanel";
import TenantUsersPanel from "./TenantUsersPanel";
import { Bot, BrainCircuit, ContactRound, Users, Gauge, MessageCircle, Pause, Play, Search, Send, Settings2, ShieldCheck, Sparkles, Zap } from "lucide-react";

async function readJson(response: Response): Promise<Record<string, any>> {
  const raw = await response.text();
  if (!raw.trim()) {
    if (!response.ok) throw new Error(`API request failed (${response.status} ${response.statusText}). The server returned an empty response.`);
    throw new Error("The server returned an empty response instead of JSON. Check the API deployment and Vercel function logs.");
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, any>;
    throw new Error("The server returned an unexpected JSON format.");
  } catch (error) {
    if (error instanceof Error && (error.message.includes("empty response") || error.message.includes("unexpected JSON format"))) throw error;
    throw new Error(`API returned invalid JSON (HTTP ${response.status}). Check the Vercel function logs.`);
  }
}

type Status = { ok: boolean; multiUser?: boolean; automationEnabled: boolean | null; telegramConfigured: boolean; aiConfigured: boolean; aiProvider?: string | null; storageConfigured?: boolean; mode: string; lastWebhookAt?: string | null; lastActivityAt?: string | null; appBaseUrl?: string | null; ownerIdsConfigured?: boolean; features?: { replyDelayMs?: { min: number; max: number }; quietHours?: { enabled: boolean; startHour?: number; endHour?: number; timezone?: string }; dailyReplyLimit?: number | null } };
const nav = [{ label: "Overview", icon: Gauge }, { label: "Inbox", icon: MessageCircle }, { label: "Users", icon: Users }, { label: "AI personality", icon: Sparkles }, { label: "Contacts", icon: ContactRound }, { label: "Memory", icon: BrainCircuit }, { label: "Automation", icon: Zap }, { label: "Settings", icon: Settings2 }];

function PersonalityPanel({ apiRequest, readJson, flash }: { apiRequest: (path: string, init?: RequestInit) => Promise<Response>; readJson: (r: Response) => Promise<Record<string, any>>; flash: (m: string) => void }) {
  const languages = [
    { id: "match the sender; English message → English reply; Amharic → Amharic", label: "Match sender" },
    { id: "Amharic preferred when possible; still match if they write pure English", label: "Amharic preferred" },
    { id: "English preferred; still match if they write pure Amharic", label: "English preferred" },
    { id: "Always reply in the same language as the last message", label: "Mirror last message" }
  ];
  const lengths = [
    { id: "concise", label: "Concise" },
    { id: "medium", label: "Medium" },
    { id: "detailed when needed", label: "Detailed" }
  ];
  const [tone, setTone] = useState(tones[0].id);
  const [language, setLanguage] = useState(languages[0].id);
  const [replyLength, setReplyLength] = useState(lengths[1].id);
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [simIn, setSimIn] = useState("");
  const [simOut, setSimOut] = useState("");
  const [simBusy, setSimBusy] = useState(false);
  const selectedTone = tones.find(t => t.id === tone);
  const selectedLanguageId = (() => {
    const lower = language.toLowerCase();
    if (lower.includes("mirror") || lower.includes("same language as the last")) return languages[3].id;
    if (lower.includes("amharic preferred")) return languages[1].id;
    if (lower.includes("english preferred")) return languages[2].id;
    if (lower.includes("match")) return languages[0].id;
    return languages.find(l => l.id === language)?.id || languages[0].id;
  })();
  const selectedLengthId = (() => {
    const lower = replyLength.toLowerCase();
    if (lower.includes("detail") || lower.includes("long")) return lengths[2].id;
    if (lower.includes("medium")) return lengths[1].id;
    return lengths[0].id;
  })();
  const load = () => {
    setLoading(true);
    return apiRequest("/api/agent/preferences").then(async r => {
      const d = await readJson(r);
      if (!r.ok) throw new Error(d.error || "Failed");
      const p = d.preferences || {};
      setPreferencesReady(true);
      if (typeof p.tone === "string" && p.tone.trim()) setTone(p.tone.trim());
      if (typeof p.language === "string" && p.language.trim()) setLanguage(p.language.trim());
      if (typeof p.replyLength === "string" && p.replyLength.trim()) setReplyLength(p.replyLength.trim());
      if (typeof p.memoryEnabled === "boolean") setMemoryEnabled(p.memoryEnabled);
    }).catch(e => flash(e instanceof Error ? e.message : "Could not load preferences")).finally(() => setLoading(false));
  };
  useEffect(() => { void load(); }, []);
  const save = () => {
    setSaving(true);
    apiRequest("/api/agent/preferences", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tone: tone.slice(0, 100), language: language.slice(0, 100), replyLength: replyLength.slice(0, 40), memoryEnabled }) })
      .then(async r => { const d = await readJson(r); if (!r.ok) throw new Error(d.error || "Failed"); flash("Personality saved."); return load(); })
      .catch(e => flash(e instanceof Error ? e.message : "Save failed")).finally(() => setSaving(false));
  };
  return (
    <div>
      <div className="notice-card"><Sparkles size={18} /><div><b>Replies should sound like you</b><p>Choose a voice and try it with a sample message.</p></div></div>
      <div className="panel settings-panel" style={{ maxWidth: "100%" }}>
        <div className="panel-heading"><div><h3><Sparkles size={17} /> Voice & style</h3><p>These preferences guide workspace replies.{loading ? " Loading…" : ""}</p></div></div>
        <label className="field-label">Tone</label>
        <div className="choice-grid">{tones.map(t => (<button key={t.id} type="button" className={"choice " + (selectedTone?.id === t.id ? "choice-selected" : "")} aria-pressed={selectedTone?.id === t.id} onClick={() => setTone(t.id)}>{t.label}</button>))}</div>
        {selectedTone && <p className="helper-text">{selectedTone.guidance}</p>}
        <label className="field-label" htmlFor="custom-tone">Custom tone</label>
        <input id="custom-tone" className="form-control" maxLength={100} value={tone} onChange={e => setTone(e.target.value)} />
        <label className="field-label">Language</label>
        <div className="choice-grid">{languages.map(t => (<button key={t.id} type="button" className={"choice " + (selectedLanguageId === t.id ? "choice-selected" : "")} onClick={() => setLanguage(t.id)}>{t.label}</button>))}</div>
        <label className="field-label">Reply length</label>
        <div className="choice-grid">{lengths.map(t => (<button key={t.id} type="button" className={"choice " + (selectedLengthId === t.id ? "choice-selected" : "")} onClick={() => setReplyLength(t.id)}>{t.label}</button>))}</div>
        <div className="toggle-row"><div><b>Use saved memories</b></div><button type="button" className={"secondary-button compact " + (memoryEnabled ? "running" : "")} onClick={() => setMemoryEnabled(v => !v)}>{memoryEnabled ? "On" : "Off"}</button></div>
        <button className="primary-button" onClick={save} disabled={saving || loading || !preferencesReady || !tone.trim()}>{saving ? "Saving…" : "Save personality"}</button>
      </div>
      <div className="panel settings-panel" style={{ maxWidth: "100%", marginTop: 16 }}>
        <div className="panel-heading"><div><h3>Test a reply</h3><p>Preview the current voice before saving. The sample stays off Telegram.</p></div></div>
        <textarea className="form-control" style={{ minHeight: 64 }} value={simIn} onChange={e => setSimIn(e.target.value)} placeholder="Sample message from a contact" />
        <button className="secondary-button" style={{ marginTop: 12 }} disabled={simBusy || !simIn.trim()} onClick={() => {
          setSimBusy(true); setSimOut("");
          apiRequest("/api/agent/simulate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: simIn.trim(), tone, language, replyLength }) })
            .then(async r => { const d = await readJson(r); if (!r.ok) throw new Error(d.error || "Failed"); setSimOut(d.escalated ? "(Needs owner review) " + (d.reason || "") : (d.reply || "")); })
            .catch(e => flash(e instanceof Error ? e.message : "Simulate failed")).finally(() => setSimBusy(false));
        }}>{simBusy ? "Thinking…" : "Generate test reply"}</button>
        {simOut ? <div className="notice-card" style={{ marginTop: 14 }}><Sparkles size={16} /><div><b>Sample reply</b><p style={{ whiteSpace: "pre-wrap" }}>{simOut}</p></div></div> : null}
      </div>
    </div>
  );
}

function ContactsPanel({ apiRequest, readJson, flash }: { apiRequest: (path: string, init?: RequestInit) => Promise<Response>; readJson: (r: Response) => Promise<Record<string, any>>; flash: (m: string) => void }) {
  const [items, setItems] = useState<Array<{ senderId: string; enabled: boolean; label?: string | null; note?: string }>>([]);
  const [loading, setLoading] = useState(true);
  const load = () => {
    setLoading(true);
    return apiRequest("/api/agent/contacts?labels=1").then(async r => {
      const d = await readJson(r);
      if (!r.ok) throw new Error(d.error || "Failed");
      setItems(d.contacts || []);
    }).catch(e => flash(e instanceof Error ? e.message : "Could not load contacts")).finally(() => setLoading(false));
  };
  useEffect(() => { void load(); }, []);
  return (
    <div>
      <div className="notice-card"><ContactRound size={18} /><div><b>Explicit allowlist only</b><p>Automatic replies only for contacts you allow.</p></div></div>
      <div className="panel" style={{ padding: "18px 22px" }}>
        <div className="section-head"><h3 style={{ margin: 0, fontSize: 14 }}>Allowed contacts</h3><button className="secondary-button compact" onClick={() => void load()}>Refresh</button></div>
        {loading && <p className="helper-text">Loading…</p>}
        {!loading && items.length === 0 && <p className="helper-text">No contacts yet. Allow them from Inbox.</p>}
        {items.map(c => (
          <div className="permission-row" key={c.senderId}>
            <div className="permission-copy"><b>{c.label || c.senderId}</b><span>{c.enabled ? "Auto-reply on" : "Manual only"}</span></div>
            <button className="secondary-button compact" onClick={() => apiRequest("/api/agent/contacts/" + encodeURIComponent(c.senderId), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: !c.enabled }) }).then(async r => { const d = await readJson(r); if (!r.ok) throw new Error(d.error || "Failed"); return load(); }).catch(e => flash(e instanceof Error ? e.message : "Update failed"))}>{c.enabled ? <><Pause size={14} /> Pause</> : <><Play size={14} /> Allow</>}</button>
          </div>
        ))}
      </div>
    </div>
  );
}

const apiBase = import.meta.env.VITE_API_BASE_URL || "";

export default function App() {
  const [page, setPage] = useState("Overview");
  const [dashboardToken, setDashboardToken] = useState(() => window.sessionStorage.getItem("dashboardApiToken") || "");
  const applyToken = (token: string) => {
    if (token) window.sessionStorage.setItem("dashboardApiToken", token);
    else window.sessionStorage.removeItem("dashboardApiToken");
    setDashboardToken(token);
  };
  return <AdminWorkspace key={dashboardToken} {...{dashboardToken, applyToken, page, setPage}} />;
}

function AdminWorkspace({ dashboardToken, applyToken, page, setPage }: {
  dashboardToken: string; applyToken(token: string): void; page: string; setPage(page: string): void;
}) {
  const [tokenInput, setTokenInput] = useState(dashboardToken);
  const [verifying, setVerifying] = useState(false);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [aiSettingsError, setAiSettingsError] = useState("");
  const [aiActionResult, setAiActionResult] = useState<{error: boolean; text: string} | null>(null);
  const [query, setQuery] = useState("");
  const [mobileThreadId, setMobileThreadId] = useState("");
  const [automation, setAutomation] = useState<boolean | null>(null);
  const [automationBusy, setAutomationBusy] = useState(false);
  const statusRequest = useRef(0);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState("");
  const [lastChecked, setLastChecked] = useState<Date | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [toast, setToast] = useState("");
  const [aiProvider, setAiProvider] = useState<"gemini" | "openai">("gemini");
  const [aiModel, setAiModel] = useState("gemini-3.5-flash-lite");
  const [aiFallbackEnabled, setAiFallbackEnabled] = useState(false);
  const [aiProviders, setAiProviders] = useState<Array<{ id: string; label: string; configured: boolean; models: string[] }>>([]);
  const [aiSettingsLoading, setAiSettingsLoading] = useState(false);
  const [ownerIdsText, setOwnerIdsText] = useState("");
  const [ownerNames, setOwnerNames] = useState<Array<{ id: string; name: string }>>([]);
  const [ownerRevision, setOwnerRevision] = useState(0);
  const [ownersReady, setOwnersReady] = useState(false);
  const [ownerIdsLoading, setOwnerIdsLoading] = useState(false);
  const [ownerIdsSaving, setOwnerIdsSaving] = useState(false);
  const [ownerIdsError, setOwnerIdsError] = useState("");
  const flash = (m: string) => { setToast(m); window.setTimeout(() => setToast(""), 3200); };
  const apiRequest = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers || {});
    if (dashboardToken) headers.set("x-dashboard-token", dashboardToken);
    return fetch(`${apiBase}${path}`, { ...init, headers });
  };
  const [inboxChoice, setInboxChoice] = useState<"shared" | "workspace" | null>(null);
  const inbox = useWorkspaceInbox(dashboardToken, apiBase, page === "Inbox" && (inboxChoice === "workspace" || !status?.multiUser), flash);
  const showInboxThread = Boolean(mobileThreadId && inbox.selected?.id === mobileThreadId);
  const multiUserInbox = status?.multiUser ?? inbox.state.multiUser;
  const showSharedInbox = multiUserInbox && inboxChoice === "shared";
  const loadStatus = async () => {
    const seq = ++statusRequest.current;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    setStatusLoading(true);
    try {
      const response = await apiRequest("/api/status", { cache: "no-store", signal: controller.signal });
      const data = await readJson(response);
      if (!response.ok) throw new Error(data.error || "Status failed");
      if (seq === statusRequest.current) {
        setStatusError("");
        setLastChecked(new Date());
        setStatus(data as Status);
        setAutomation(typeof data.automationEnabled === "boolean" ? data.automationEnabled : null);
      }
    } catch (error) {
      if (seq === statusRequest.current) {
        setAutomation(null);
        setStatusError(controller.signal.aborted ? "The status check timed out." : error instanceof Error ? error.message : "Status unavailable.");
      }
    } finally {
      window.clearTimeout(timeout);
      if (seq === statusRequest.current) setStatusLoading(false);
    }
  };
  const verifyToken = async () => {
    const token = tokenInput.trim();
    if (!token || verifying) return;
    setVerifying(true);
    try {
      const response = await fetch(apiBase + "/api/agent/session", { headers: { "x-dashboard-token": token }, cache: "no-store" });
      const data = await readJson(response);
      if (!response.ok || data.authenticated !== true) throw new Error(data.error || "Dashboard verification failed.");
      applyToken(token);
      setSettingsRevision(value => value + 1);
      if (token === dashboardToken) void loadStatus();
      flash("Dashboard token verified.");
    } catch (error) {
      flash(error instanceof Error ? error.message : "Dashboard verification failed.");
    } finally { setVerifying(false); }
  };
  const tokenControls = (id: string) => <form onSubmit={event => { event.preventDefault(); void verifyToken(); }}>
    <label className="field-label" htmlFor={id}>Dashboard API token</label>
    <input id={id} className="form-control" type="password" autoComplete="off" value={tokenInput} disabled={verifying} onChange={event => setTokenInput(event.target.value)} placeholder="DASHBOARD_API_TOKEN" />
    <button className="secondary-button compact" disabled={!tokenInput.trim() || verifying}>{verifying ? "Verifying…" : "Verify & refresh status"}</button>
    {dashboardToken && <button className="text-link" type="button" disabled={verifying} onClick={() => applyToken("")}>Disconnect</button>}
  </form>;
  useEffect(() => { void loadStatus(); const t = window.setInterval(() => void loadStatus(), 30000); return () => { window.clearInterval(t); statusRequest.current++; }; }, [dashboardToken]);
  useEffect(() => {
    if (!dashboardToken) return;
    let active = true;
    setAiSettingsError("");
    setAiSettingsLoading(true);
    apiRequest("/api/agent/ai-settings").then(async r => {
      const d = await readJson(r);
      if (!r.ok) throw new Error(d.error || "Could not load AI settings.");
      if (active) {
        if (d.settings?.provider === "gemini" || d.settings?.provider === "openai") setAiProvider(d.settings.provider);
        if (d.settings?.model) setAiModel(String(d.settings.model));
        if (typeof d.settings?.fallbackEnabled === "boolean") setAiFallbackEnabled(d.settings.fallbackEnabled);
        if (Array.isArray(d.providers)) setAiProviders(d.providers);
      }
    }).catch(error => { if (active) setAiSettingsError(error.message || "Could not load AI settings."); }).finally(() => { if (active) setAiSettingsLoading(false); });
    return () => { active = false; };
  }, [dashboardToken, settingsRevision]);
  useEffect(() => {
    if (!dashboardToken) { setOwnerIdsText(""); return; }
    let active = true;
    setOwnersReady(false);
    setOwnerIdsError("");
    setOwnerIdsLoading(true);
    apiRequest("/api/agent/owner-ids").then(async r => {
      const d = await readJson(r);
      if (!r.ok) throw new Error(d.error || "Could not load owner IDs.");
      if (active) {
        setOwnerIdsText((d.ownerIds || []).join("\n"));
        setOwnerNames(d.owners || []);
        setOwnersReady(true);
      }
    }).catch(error => { if (active) setOwnerIdsError(error.message || "Could not load owner IDs."); }).finally(() => { if (active) setOwnerIdsLoading(false); });
    return () => { active = false; };
  }, [dashboardToken, settingsRevision, ownerRevision]);
  const toggleAutomation = () => {
    if (!dashboardToken) { flash("Enter token in Settings."); return; }
    if (automation === null || automationBusy) return;
    setAutomationBusy(true);
    ++statusRequest.current;
    setStatusLoading(false);
    const path = automation ? "/api/agent/pause" : "/api/agent/resume";
    apiRequest(path, { method: "POST" }).then(async r => {
      const d = await readJson(r);
      if (!r.ok) throw new Error(d.error || "Request failed");
      setAutomation(Boolean(d.automationEnabled));
      flash(d.automationEnabled ? "Automation enabled." : "Automation paused.");
      return loadStatus();
    }).catch(e => flash(e instanceof Error ? e.message : "Failed")).finally(() => setAutomationBusy(false));
  };
  const emergencyStop = () => {
    if (!dashboardToken || automationBusy) return;
    setAutomationBusy(true);
    ++statusRequest.current;
    setStatusLoading(false);
    apiRequest("/api/agent/emergency-stop", { method: "POST" }).then(async r => {
      const d = await readJson(r);
      if (!r.ok) throw new Error(d.error || "Failed");
      setAutomation(false);
      flash("Emergency stop applied.");
      return loadStatus();
    }).catch(e => flash(e instanceof Error ? e.message : "Failed")).finally(() => setAutomationBusy(false));
  };
  const saveOwnerIds = () => {
    const ids = [...new Set(ownerIdsText.split(/[\s,;]+/).map(v => v.trim()).filter(Boolean))];
    if (!ids.length || ids.length > 100 || ids.some(id => !/^[1-9][0-9]{0,19}$/.test(id))) {
      setOwnerIdsError("Enter 1–100 valid Telegram accounts using their numeric IDs.");
      return;
    }
    setOwnerIdsSaving(true); setOwnerIdsError("");
    apiRequest("/api/agent/owner-ids", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ownerIds: ids }) })
      .then(async r => { const d = await readJson(r); if (!r.ok) throw new Error(d.error || "Save failed"); setOwnerIdsText((d.ownerIds || ids).join("\n")); setOwnerRevision(value => value + 1); flash("Owner IDs saved."); })
      .catch(e => setOwnerIdsError(e instanceof Error ? e.message : "Save failed"))
      .finally(() => setOwnerIdsSaving(false));
  };
  const runModelAction = async (test: boolean) => {
    if (aiSettingsLoading) return;
    setAiSettingsLoading(true);
    setAiActionResult(null);
    try {
      const response = await apiRequest(test ? "/api/agent/ai-settings/test" : "/api/agent/ai-settings", {
        method: test ? "POST" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: aiProvider, model: aiModel, fallbackEnabled: aiFallbackEnabled })
      });
      const data = await readJson(response);
      if (!response.ok) throw new Error(data.error || "AI model request failed.");
      const confirmed = test ? data.tested === true && data.provider === aiProvider && data.model === aiModel
        : data.settings?.provider === aiProvider && data.settings?.model === aiModel && data.settings?.fallbackEnabled === aiFallbackEnabled;
      if (!confirmed) throw new Error(test ? "Model test could not be confirmed." : "Saved settings could not be confirmed. Refresh to check them.");
      setAiActionResult({error: false, text: test ? "Model test passed." : "AI provider settings saved."});
    } catch (error) { setAiActionResult({error: true, text: error instanceof Error ? error.message : "AI model request failed."}); }
    finally { setAiSettingsLoading(false); }
  };
  const contacts = inbox.state.contacts || [];
  const filtered = useMemo(() => {
    let list = contacts;
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      list = list.filter(c => c.name.toLowerCase().includes(q) || c.handle.toLowerCase().includes(q) || (c.senderId || "").includes(q));
    }
    return list;
  }, [contacts, query]);
  const reported = statusError ? null : status;
  const missingStatus = statusLoading && !lastChecked ? "Checking…" : "Unavailable";
  const configured = (value?: boolean) => typeof value === "boolean" ? (value ? "Configured" : "Not configured") : missingStatus;
  const activity = reported?.lastActivityAt ? new Date(reported.lastActivityAt) : null;
  const telegramLabel = typeof reported?.telegramConfigured === "boolean"
    ? (reported.telegramConfigured ? "Telegram configured" : "Telegram setup needed")
    : (statusLoading && !lastChecked ? "Checking Telegram…" : "Telegram status unavailable");
  return (
  <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Bot size={20} /></div><div><strong>telegram<span>agent</span></strong><small>PERSONAL AI</small></div></div>
      <div className="nav-label">Workspace</div>
      <nav>{nav.map(item => (
        <button key={item.label} type="button" className={"nav-item " + (page === item.label ? "active" : "")} onClick={() => setPage(item.label)} aria-current={page === item.label ? "page" : undefined}><item.icon size={16} aria-hidden /><span>{item.label}</span></button>
      ))}</nav>
      <div className="sidebar-bottom">
        <div className="token-box">
          {tokenControls("sidebar-token")}
          <p className="helper-text">Required for Settings, Automation, Inbox.</p>
        </div>
      </div>
    </aside>
    <main className="main-area">
      <header className="topbar"><div className="crumb">Workspace / <b>{page}</b></div><div className="connection-pill"><span className={"dot " + (reported?.telegramConfigured ? "green" : "amber")}></span>{telegramLabel}</div></header>
      <div className="content">
        {page === "Overview" ? <div>
          <div className="page-heading"><div><h1>Overview</h1>
            <p>{lastChecked ? <>Last successful check <time dateTime={lastChecked.toISOString()}>{lastChecked.toLocaleString()}</time></> : statusLoading ? "Checking workspace status…" : "No successful status check yet."}</p></div>
            <button type="button" className="secondary-button" disabled={statusLoading || automationBusy} onClick={() => void loadStatus()}>{statusLoading ? "Refreshing…" : "Refresh status"}</button>
          </div>
          {statusError && <div className="notice-card" role="alert"><div><b>Workspace status unavailable</b><p>{statusError}</p></div></div>}
          {!dashboardToken && <div className="notice-card"><ShieldCheck size={18} /><div><b>Dashboard token required for workspace controls</b><p>Enter your dashboard token in Settings to manage this workspace.</p></div></div>}
          <dl className="stats-grid overview-stats" aria-label="Workspace status">
            <div className="stat-card"><dt className="stat-label">Reply mode</dt><dd className="stat-value">{reported ? (reported.multiUser ? "Personal drafts" : "Workspace replies") : missingStatus}</dd></div>
            <div className="stat-card"><dt className="stat-label">Telegram credentials</dt><dd className="stat-value">{configured(reported?.telegramConfigured)}</dd></div>
            <div className="stat-card"><dt className="stat-label">Workspace AI model</dt><dd className="stat-value">{reported?.aiConfigured ? reported.aiProvider || "Configured" : configured(reported?.aiConfigured)}</dd></div>
            <div className="stat-card"><dt className="stat-label">Supabase storage</dt><dd className="stat-value">{configured(reported?.storageConfigured)}</dd></div>
          </dl>
          <section className="panel overview-panel" aria-label="Workspace controls">
            {status?.multiUser ? <div className="toggle-row"><div><b>Personal draft settings</b><p>Each connected account manages its own drafts.</p></div>
              <button type="button" className="secondary-button compact" disabled={!dashboardToken} onClick={() => setPage("Users")}>View connected users</button></div>
            : <div className="toggle-row"><div><b>Workspace automation</b><p>{automation === null ? "Unknown" : automation ? "Automatic replies are on." : "Automatic replies are paused."}</p></div>
              <button type="button" className="secondary-button compact" onClick={toggleAutomation} disabled={!dashboardToken || automationBusy || automation === null}>{automation ? "Pause" : "Start"}</button></div>}
            <div className="toggle-row"><div><b>Last workspace activity</b><p>{activity && Number.isFinite(activity.getTime())
              ? <time dateTime={activity.toISOString()}>{activity.toLocaleString()}</time> : reported ? "No timestamp available" : missingStatus}</p></div>
              <button type="button" className="secondary-button compact" disabled={!dashboardToken} onClick={() => { setInboxChoice(status?.multiUser ? null : "workspace"); setMobileThreadId(""); setPage("Inbox"); }}>{status?.multiUser ? "Open owner inbox" : "Open workspace inbox"}</button></div>
          </section>
        </div>
        : page === "Automation" ? <div>
          <div className="page-heading"><div><div className="eyebrow">Control</div><h1>Automation</h1><p>Start, pause, or emergency-stop automatic replies.</p></div></div>
          <div className="notice-card"><Zap size={18} /><div><b>Status: {automation === null ? "Unknown" : automation ? "ON" : "OFF"}</b><p>{status?.aiProvider || "AI provider from server status"}</p></div></div>
          <div className="panel settings-panel">
            <button type="button" className={"primary-button " + (automation ? "running" : "")} onClick={toggleAutomation} disabled={!dashboardToken || automationBusy || automation === null}>{automation ? "Pause automation" : "Start automation"}</button>
            <button type="button" className="danger-button" style={{ marginTop: 12 }} disabled={!dashboardToken || automationBusy} onClick={emergencyStop}>Emergency stop</button>
            <p className="helper-text">Resume requires Telegram + AI credentials and at least one allowed contact in Inbox.</p>
          </div>
          <div className="panel settings-panel" style={{ marginTop: 16 }}>
            <div className="panel-heading"><div><h3>Smart features</h3><p>Configured via Vercel environment variables.</p></div></div>
            <div className="permission-row"><div className="permission-copy"><b>Human reply delay</b><span>{status?.features?.replyDelayMs ? `${status.features.replyDelayMs.min}–${status.features.replyDelayMs.max} ms` : "~1.5–3s default"}</span></div></div>
            <div className="permission-row"><div className="permission-copy"><b>Quiet hours</b><span>{status?.features?.quietHours?.enabled ? `${status.features.quietHours.startHour}:00–${status.features.quietHours.endHour}:00` : "Off"}</span></div></div>
            <div className="permission-row"><div className="permission-copy"><b>Daily limit</b><span>{status?.features?.dailyReplyLimit ? `${status.features.dailyReplyLimit}/day` : "Unlimited"}</span></div></div>
          </div>
        </div>
        : page === "Settings" ? <div>
          <div className="page-heading"><div><div className="eyebrow">Configuration</div><h1>Settings</h1><p>Token, owners, AI model, and webhook tools.</p></div></div>
          <div className="panel settings-panel">
            {tokenControls("settings-token")}
            <p className="helper-text">Must match DASHBOARD_API_TOKEN in Vercel. Sent as x-dashboard-token on every authenticated request.</p>
          </div>
          <div className="panel settings-panel" style={{ marginTop: 16 }}>
            <div className="panel-heading"><div><h3>Telegram Business owners</h3><p>Authorized accounts shown by their Telegram names.</p></div></div>
            <div className="permission-list">{ownerNames.map(owner => <div className="permission-row" key={owner.id}><div className="permission-copy"><b>{owner.name}</b><span>Telegram ID {owner.id}{owner.name === "Name unavailable" ? " · Name unavailable" : ""}</span></div></div>)}</div>
            <label className="field-label" htmlFor="owner-ids">Add or edit owner accounts (Telegram IDs)</label>
            <textarea id="owner-ids" className="form-control" rows={5} style={{ maxWidth: "100%" }} value={ownerIdsText} onChange={e => setOwnerIdsText(e.target.value)} disabled={!dashboardToken || !ownersReady || ownerIdsLoading || ownerIdsSaving} placeholder={"123456789\n987654321"} />
            {ownerIdsError ? <p className="helper-text" role="alert" style={{ color: "#ffb5c0" }}>{ownerIdsError}</p> : null}
            <button type="button" className="primary-button" style={{ marginTop: 12 }} disabled={!dashboardToken || !ownersReady || ownerIdsLoading || ownerIdsSaving} onClick={saveOwnerIds}>{ownerIdsSaving ? "Saving…" : "Save owner IDs"}</button>
          </div>
          <div className="panel settings-panel" style={{ marginTop: 16 }}>
            <div className="panel-heading"><div><h3>AI provider & model</h3><p>{aiSettingsLoading ? "Loading…" : "Choose the model that writes automatic replies."}</p></div></div>
            {aiSettingsError && <p role="alert">{aiSettingsError}</p>}
            <label className="field-label" htmlFor="ai-provider">AI provider</label>
            <select id="ai-provider" className="form-control" value={aiProvider} disabled={!dashboardToken || aiSettingsLoading || Boolean(aiSettingsError)} onChange={e => { setAiActionResult(null); const next = e.target.value as "gemini" | "openai"; setAiProvider(next); setAiModel(next === "openai" ? "gpt-4o-mini" : "gemini-3.5-flash-lite"); }}>
              {(aiProviders.length ? aiProviders : [{id:"gemini",label:"Google Gemini",configured:true,models:["gemini-3.5-flash-lite"]},{id:"openai",label:"OpenAI",configured:false,models:["gpt-4o-mini","gpt-4o"]}]).map(p => <option key={p.id} value={p.id} disabled={!p.configured}>{p.label}{p.configured ? "" : " (API key missing)"}</option>)}
            </select>
            <label className="field-label" htmlFor="ai-model">Model</label>
            <select id="ai-model" className="form-control" value={aiModel} disabled={!dashboardToken || aiSettingsLoading || Boolean(aiSettingsError)} onChange={e => { setAiActionResult(null); setAiModel(e.target.value); }}>
              {(aiProviders.find(p => p.id === aiProvider)?.models || (aiProvider === "openai" ? ["gpt-4o-mini","gpt-4o"] : ["gemini-3.5-flash-lite"])).map(model => <option key={model} value={model}>{model}</option>)}
            </select>
            <label className="toggle-row provider-fallback" style={{ marginTop: 12 }}>
              <input type="checkbox" checked={aiFallbackEnabled} disabled={!dashboardToken || aiSettingsLoading || Boolean(aiSettingsError) || (!aiFallbackEnabled && aiProvider !== "openai" && !aiProviders.some(p => p.id !== aiProvider && p.configured))} onChange={e => { setAiActionResult(null); setAiFallbackEnabled(e.target.checked); }} />
              <span><b>Automatic provider fallback</b><small>Use another configured provider during a temporary outage or quota limit.{aiProvider === "openai" ? " If Gemini is unavailable, another OpenAI model may be tried." : !aiProviders.some(p => p.id === "openai" && p.configured) ? " Configure OPENAI_API_KEY on the server to enable fallback." : ""}</small></span>
            </label>
            <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
              <button type="button" className="secondary-button compact" disabled={!dashboardToken || aiSettingsLoading || Boolean(aiSettingsError)} onClick={() => void runModelAction(false)}>Save AI settings</button>
              <button type="button" className="secondary-button compact" disabled={!dashboardToken || aiSettingsLoading || Boolean(aiSettingsError)} onClick={() => void runModelAction(true)}>Test model</button>
            </div>
            {aiActionResult && <p role={aiActionResult.error ? "alert" : "status"}>{aiActionResult.text}</p>}
          </div>
          <div style={{ marginTop: 16 }}><WebhookPanel enabled={Boolean(dashboardToken)} apiRequest={apiRequest} readJson={readJson} /></div>
        </div>
        : page === "Users" ? (dashboardToken ? <TenantUsersPanel apiRequest={apiRequest} /> : <p className="helper-text">Enter your dashboard token in Settings to view connected users.</p>)
        : page === "Contacts" ? <div><div className="page-heading"><h1>Contacts</h1></div>{!dashboardToken ? <p className="helper-text">Enter token in Settings.</p> : <ContactsPanel apiRequest={apiRequest} readJson={readJson} flash={flash} />}</div>
        : page === "Memory" ? <div><div className="page-heading"><h1>Memory</h1></div>{!dashboardToken ? <p className="helper-text">Enter token in Settings.</p> : <MemoryPanel key={JSON.stringify([apiBase, dashboardToken])} apiRequest={apiRequest} readJson={readJson} flash={flash} />}</div>
        : page === "AI personality" ? <div><div className="page-heading"><h1>AI personality</h1></div>{!dashboardToken ? <p className="helper-text">Enter token in Settings.</p> : <PersonalityPanel apiRequest={apiRequest} readJson={readJson} flash={flash} />}</div>
        : page === "Inbox" ? <div>
          {dashboardToken && multiUserInbox && (
            <div className="inbox-toolbar" role="group" aria-label="Inbox source">
              <button className="secondary-button compact" aria-pressed={showSharedInbox} onClick={() => setInboxChoice("shared")}>Shared inboxes</button>
              <button className="secondary-button compact" aria-pressed={!showSharedInbox} onClick={() => setInboxChoice(null)}>Owner inbox</button>
            </div>
          )}
          {multiUserInbox && dashboardToken ? (showSharedInbox ? <TenantUsersPanel key="shared" sharedOnly apiRequest={apiRequest} /> : <TenantUsersPanel key="owner" ownerOnly apiRequest={apiRequest} />) : <>
          <WorkspaceInboxHeader refresh={inbox.refresh} clear={inbox.clear} loading={inbox.state.loading} cleaning={inbox.state.cleaning}
            canRefresh={Boolean(dashboardToken) && !inbox.state.loading && !inbox.state.cleaning}
            canClear={Boolean(dashboardToken) && !inbox.state.cleaning && !inbox.state.sending && !inbox.state.permissionPending.length} />
          {inbox.state.cleanupResult && <p role={inbox.state.cleanupResult.role}>{inbox.state.cleanupResult.text}</p>}
          {dashboardToken && multiUserInbox ? <p className="helper-text">This inbox shows stored workspace conversations. Open Shared inboxes for new conversations from accounts that granted access.</p> : null}
          {!dashboardToken ? <div className="notice-card"><ShieldCheck size={18} /><div><b>Token required</b><p>Enter the dashboard token to load conversations.</p></div></div> : null}
          {inbox.state.error ? <div className="notice-card" role="alert"><ShieldCheck size={18} /><div><b>Inbox error</b><p>{inbox.state.error}</p></div></div> : null}
          <div className="inbox-toolbar"><div className="inbox-count"><b>{filtered.length}</b> <span>conversations</span></div>
            <div className="searchbox"><Search size={16} /><input aria-label="Search" placeholder="Search…" value={query} onChange={e => setQuery(e.target.value)} /></div></div>
          <div className="inbox-layout">
            <section className={"inbox-list" + (showInboxThread ? " mobile-hidden" : "")}>
              {filtered.map(c => (
                <button key={c.id} type="button" className={"conversation " + (inbox.state.selectedId === c.id ? "selected" : "")} onClick={() => { inbox.select(c.id); setMobileThreadId(c.id); }}>
                  <div className="contact-avatar">{c.initials}</div>
                  <div className="conversation-copy"><div className="conversation-name"><b>{c.name}</b><time>{c.time}</time></div><p>{c.last}</p>
                    <div className="conversation-tags"><span className={c.allowed ? "tag enabled" : "tag paused"}>{c.allowed === null ? "Permission unavailable" : c.allowed ? "AI enabled" : "Manual"}</span></div></div>
                </button>
              ))}
              {!contacts.length && inbox.state.loading ? <p role="status">Loading conversations…</p> : null}
              {!filtered.length && dashboardToken && !inbox.state.loading && !inbox.state.error ? <div className="empty-state"><b>{contacts.length ? "No matching conversations" : "No conversations"}</b>
                {contacts.length ? <button type="button" className="secondary-button compact" onClick={() => setQuery("")}>Clear search</button> : multiUserInbox ? <><p>Connected accounts that granted administrator access appear in Shared inboxes.</p><button type="button" className="secondary-button compact" onClick={() => setInboxChoice("shared")}>Open shared inboxes</button></> : null}</div> : null}
            </section>
            <section className={"chat-panel" + (!showInboxThread ? " mobile-hidden" : "")}>
              {inbox.selected ? <>
                <div className="chat-header"><button type="button" aria-label="Back to conversations" className="secondary-button compact" onClick={() => setMobileThreadId("")}>Back</button><div className="chat-contact"><b>{inbox.selected.name}</b><span>{inbox.selected.handle}</span></div>
                  <button type="button" className="secondary-button compact" disabled={!inbox.selected.senderId || inbox.selected.allowed === null || inbox.state.cleaning || inbox.state.permissionPending.includes(inbox.selected.senderId)} onClick={() => void inbox.toggle(inbox.selected!.id)}>{inbox.selected.allowed ? <><Pause size={14} /> Pause AI</> : <><Play size={14} /> Allow AI</>}</button></div>
                <div className="message-stream">
                  {inbox.state.historyLoading && !inbox.selected.messages.length ? <p role="status">Loading conversation…</p> : null}
                  {inbox.state.historyError ? <div className="notice-card" role="alert"><div><b>Could not load messages</b><p>{inbox.state.historyError}</p><button type="button" className="secondary-button compact" onClick={() => void inbox.refresh()}>Retry</button></div></div> : null}
                  {inbox.state.olderLoading ? <p className="helper-text">Loading older messages…</p> : inbox.state.hasMore ? <button type="button" className="secondary-button compact" onClick={() => void inbox.loadOlder()}>Load older messages</button> : null}
                  {inbox.selected.messages.map(m => (
                  <div key={m.id} className={"message-row " + (m.from === "ai" ? "outgoing" : "")}><div className={"bubble " + (m.from === "ai" ? "bubble-ai" : "bubble-them")}>{m.text}<time>{m.time}</time></div></div>
                ))}{!inbox.selected.messages.length && !inbox.state.historyLoading && !inbox.state.historyError ? <p className="helper-text">No stored messages</p> : null}</div>
                <div className="reply-box">
                  <textarea aria-label="Reply message" maxLength={4096} value={inbox.draft} onChange={e => inbox.setDraft(e.target.value)} rows={2} placeholder="Manual reply…" disabled={inbox.state.sending || inbox.state.cleaning} />
                  <div className="reply-tools"><span className="helper-text" style={{ margin: 0 }}>Sends as you via Telegram</span>
                    <button type="button" className="send-button" onClick={() => void inbox.send()} disabled={!inbox.draft.trim() || inbox.state.sending || inbox.state.cleaning}><Send size={16} /> {inbox.state.sending ? "Sending…" : "Send"}</button></div>
                </div>
              </> : <div className="empty-state"><b>Select a conversation</b><p>Choose a chat from the list to read and reply.</p></div>}
            </section>
          </div>
          </>}
        </div>
        : <div className="page-heading"><h1>{page}</h1></div>}
      </div>
    </main>
    {toast ? <div className="toast">{toast}</div> : null}
  </div>
  );
}
