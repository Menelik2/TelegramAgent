import { useEffect, useState } from "react";

type KeyResponse = { ok?: boolean; configured?: boolean; canSave?: boolean };
type Props = { api(path: string, method?: string, body?: unknown): Promise<KeyResponse> };

export default function TenantGeminiKey({ api }: Props) {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [canSave, setCanSave] = useState(true);
  const [key, setKey] = useState("");
  const [pending, setPending] = useState<"load" | "save" | "remove" | null>("load");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    setPending("load");
    setError("");
    setNotice("");
    api("/ai-key").then(result => {
      if (typeof result.configured !== "boolean") throw new Error("Could not confirm your key settings.");
      if (active) { setConfigured(result.configured); setCanSave(result.canSave !== false); }
    }).catch(reason => {
      if (active) { setConfigured(null); setError(reason instanceof Error ? reason.message : "Could not load key settings."); }
    }).finally(() => { if (active) setPending(null); });
    return () => { active = false; };
  }, [api, revision]);

  async function update(remove: boolean) {
    if (pending || configured === null) return;
    if (remove && !window.confirm("Remove your Gemini key and use the shared provider if configured?")) return;
    setPending(remove ? "remove" : "save");
    setNotice("");
    setError("");
    try {
      const result = await api("/ai-key", remove ? "DELETE" : "PUT", remove ? undefined : { apiKey: key.trim() });
      if (!result.ok || result.configured !== !remove) throw new Error("Could not confirm the change. Check key status before retrying.");
      setConfigured(result.configured);
      setKey("");
      setNotice(remove ? "Personal key removed." : "Gemini verified your key. It’s saved for this account.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not confirm the change.");
    } finally { setPending(null); }
  }

  return <form onSubmit={event => { event.preventDefault(); void update(false); }}>
    <h3>Your Gemini API key</h3>
    <p>{pending === "load" ? "Checking key status…" : configured === null ? "Key status unavailable." : configured ? "A personal Gemini key is saved for this account." : "No personal key saved. Replies use the shared provider if configured."}</p>
    {!canSave && <p role="alert">Personal key storage needs server setup. Ask the operator to configure APP_ENCRYPTION_KEY and redeploy.</p>}
    <label>{configured ? "Replacement Gemini API key" : "Gemini API key"}
      <input type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={256}
        disabled={!canSave || pending !== null || configured === null} value={key} placeholder="Paste your Gemini API key"
        onChange={event => { setKey(event.target.value); setError(""); setNotice(""); }} />
    </label>
    <p>Verification sends a short test prompt to Gemini. Your key is stored encrypted.</p>
    <button type="submit" disabled={!canSave || pending !== null || configured === null || !key.trim()}>
      {pending === "save" ? "Verifying…" : configured ? "Verify & replace key" : "Verify & save key"}
    </button>
    {configured && <button type="button" className="tenant-secondary" disabled={pending !== null} onClick={() => void update(true)}>
      {pending === "remove" ? "Removing…" : "Remove key"}
    </button>}
    {error && <div role="alert"><p>{error}</p><button type="button" className="tenant-secondary" disabled={pending !== null}
      onClick={() => setRevision(value => value + 1)}>Check key status</button></div>}
    {notice && <p role="status">{notice}</p>}
  </form>;
}
