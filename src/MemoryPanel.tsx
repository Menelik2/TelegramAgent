import { useEffect, useRef, useState } from "react";
import type { AgentMemory } from "../server/profile-types";

type Props = {
  apiRequest: (path: string, init?: RequestInit) => Promise<Response>;
  readJson: (response: Response) => Promise<Record<string, any>>;
  flash: (message: string) => void;
};

const endpoint = "/api/agent/memories";

export default function MemoryPanel({ apiRequest, readJson, flash }: Props) {
  const [items, setItems] = useState<AgentMemory[]>([]);
  const [before, setBefore] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [category, setCategory] = useState("preference");
  const [editing, setEditing] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [writing, setWriting] = useState(false);
  const [persistent, setPersistent] = useState(false);
  const readVersion = useRef(0);
  const writePending = useRef(false);

  async function request(path: string, init?: RequestInit) {
    const response = await apiRequest(path, init);
    const data = await readJson(response);
    if (!response.ok) throw new Error(data.error || "Memory request failed.");
    return data;
  }

  async function load(cursor?: number) {
    const version = ++readVersion.current;
    setLoading(true);
    setError("");
    try {
      const data = await request(cursor ? endpoint + "?before=" + cursor : endpoint);
      if (version !== readVersion.current) return;
      setPersistent(data.persistent !== false);
      if (data.persistent === false) throw new Error("Connect Supabase to save workspace memories.");
      setItems(previous => cursor ? [...previous, ...data.memories] : data.memories);
      setBefore(data.nextBefore ?? null);
    } catch (e) {
      if (version === readVersion.current) setError(e instanceof Error ? e.message : "Could not load memories.");
    } finally {
      if (version === readVersion.current) setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    return () => { readVersion.current++; };
  }, []);

  async function save(method: "POST" | "PATCH" | "DELETE", id?: number, body?: Partial<AgentMemory>) {
    if (writePending.current) return;
    writePending.current = true;
    setWriting(true);
    setError("");
    try {
      const data = await request(id ? endpoint + "/" + id : endpoint, {
        method,
        ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      });
      if (method === "POST") {
        setDraft("");
        flash("Memory saved.");
        await load();
      } else if (method === "PATCH") {
        setItems(previous => previous.map(item => item.id === id ? { ...item, ...data.changes } : item));
        setEditing(null);
        flash("Memory updated.");
      } else {
        setItems(previous => previous.filter(item => item.id !== id));
        flash("Memory deleted.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the change.");
    } finally {
      writePending.current = false;
      setWriting(false);
    }
  }

  const busy = loading || writing;
  const locked = busy || !persistent;
  return <>
    <div className="panel settings-panel">
      <p className="helper-text">When saved memories are on in AI personality, workspace replies can use the 30 newest enabled notes.</p>
      <div className="field-label" id="memory-category">Category</div>
      <div className="choice-grid" role="group" aria-labelledby="memory-category">
        {["preference", "fact", "style", "boundary"].map(c => <button type="button" key={c}
          className={"choice " + (category === c ? "choice-selected" : "")} aria-pressed={category === c}
          disabled={writing} onClick={() => setCategory(c)}>{c}</button>)}
      </div>
      <label className="field-label" htmlFor="new-memory">Memory</label>
      <textarea id="new-memory" className="form-control" rows={3} disabled={writing} maxLength={1000}
        value={draft} onChange={e => setDraft(e.target.value)} placeholder="Short fact the agent should remember" />
      <button className="primary-button" disabled={locked || editing !== null || draft.trim().length < 2}
        onClick={() => void save("POST", undefined, { memory: draft.trim(), category })}>Save memory</button>
    </div>
    <div className="panel memory-list">
      <div className="section-head"><h3>Saved memories</h3>
        <button className="text-link" disabled={busy || editing !== null} onClick={() => void load()}>Refresh</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {loading && <p role="status">Loading memories…</p>}
      {!loading && !error && !items.length && !before && <p className="helper-text">No memories yet.</p>}
      {items.map(item => <article className="memory-card" key={item.id}>
        <div><b>{item.category}</b> · {item.enabled ? "Enabled" : "Paused"}</div>
        {editing === item.id ? <>
          <label className="field-label" htmlFor="edit-memory">Edit memory</label>
          <textarea autoFocus id="edit-memory" className="form-control" rows={3} maxLength={1000}
            value={editText} disabled={writing} onChange={e => setEditText(e.target.value)} />
          <div className="memory-actions">
            <button className="secondary-button compact" disabled={locked || editText.trim().length < 2}
              onClick={() => void save("PATCH", item.id, { memory: editText.trim() })}>Save changes</button>
            <button className="text-link" disabled={writing} onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </> : <>
          <p>{item.memory}</p>
          <div className="memory-actions">
            <button className="text-link" disabled={locked || editing !== null} onClick={() => { setEditText(item.memory); setEditing(item.id); }}>Edit</button>
            <button className="text-link" disabled={locked || editing !== null}
              onClick={() => void save("PATCH", item.id, { enabled: !item.enabled })}>{item.enabled ? "Pause" : "Resume"}</button>
            <button className="text-link" disabled={locked || editing !== null} onClick={() => void save("DELETE", item.id)}>Delete</button>
          </div>
        </>}
      </article>)}
      {before && <button className="secondary-button" disabled={locked || editing !== null} onClick={() => void load(before)}>Load older memories</button>}
    </div>
  </>;
}
