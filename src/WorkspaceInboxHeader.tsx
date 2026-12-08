import { useRef, useState } from "react";

type Props = {
  canRefresh: boolean;
  canClear: boolean;
  loading: boolean;
  cleaning: boolean;
  refresh: () => Promise<boolean>;
  clear: () => Promise<void>;
};

export default function WorkspaceInboxHeader({ canRefresh, canClear, loading, cleaning, refresh, clear }: Props) {
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const confirmed = confirmation?.trim().toUpperCase() === "CLEAR INBOX";
  const cancel = () => {
    setConfirmation(null);
    opener.current?.focus();
  };

  return <>
    <div className="page-heading"><h1>Workspace inbox</h1>
      <div className="inbox-heading-actions">
        <button type="button" className="secondary-button" disabled={!canRefresh} onClick={() => void refresh()}>{loading ? "Loading…" : "Refresh"}</button>
        <button type="button" className="secondary-button" disabled={!canClear} ref={opener}
          aria-expanded={confirmation !== null} onClick={() => setConfirmation("")}>{cleaning ? "Clearing…" : "Clear inbox"}</button>
      </div>
    </div>
    {confirmation !== null && <form className="panel inbox-clear-form" aria-labelledby="inbox-clear-heading"
      onKeyDown={event => { if (event.key === "Escape") cancel(); }}
      onSubmit={event => {
        event.preventDefault();
        if (!confirmed || !canClear) return;
        setConfirmation(null);
        void clear();
      }}>
      <h2 id="inbox-clear-heading">Clear the workspace inbox?</h2>
      <p>This permanently removes every stored workspace conversation, message copy, and local reply draft. Telegram keeps the original chats.</p>
      <label htmlFor="inbox-clear-phrase" className="field-label">Type CLEAR INBOX to confirm</label>
      <input id="inbox-clear-phrase" className="form-control" autoFocus autoComplete="off" value={confirmation} onChange={e => setConfirmation(e.target.value)} />
      <div className="inbox-heading-actions">
        <button type="button" className="secondary-button" onClick={cancel}>Cancel</button>
        <button type="submit" className="danger-button" disabled={!confirmed || !canClear}>Confirm cleanup</button>
      </div>
    </form>}
  </>;
}
