import type { TenantMessage } from "./tenant-store.js";

export type ConversationContextOptions = {
  contactName?: string;
  since?: string | null;
  maxCharacters?: number;
};

/**
 * Build a bounded, speaker-aware transcript for follow-up understanding.
 * The caller supplies only the current chat's history, so contact context
 * cannot leak across Telegram conversations.
 */
export function buildConversationContext(
  history: readonly TenantMessage[],
  options: ConversationContextOptions = {}
): string {
  const maxCharacters = Math.max(1000, Math.min(options.maxCharacters ?? 16000, 20000));
  const contactName = cleanLabel(options.contactName) || "Contact";
  const since = options.since ? Date.parse(options.since) : Number.NaN;
  const ordered = [...history].reverse();
  const lines: string[] = [];
  let previousKey = "";

  for (const message of ordered) {
    if (message.direction === "outgoing" && (!since || Date.parse(message.created_at) < since)) continue;
    const author = message.direction === "incoming"
      ? contactName
      : message.ai_generated ? "Agent" : "Owner writing example";
    const text = String(message.body || "").trim().slice(0, 760);
    if (!text) continue;

    // Collapse exact adjacent retries, but preserve corrections and new turns.
    const key = author + ":" + normalize(text);
    if (key === previousKey) continue;
    previousKey = key;
    lines.push(JSON.stringify({ author, text }));
  }

  return lines.join("\n").slice(-maxCharacters);
}

function cleanLabel(value?: string): string {
  if (!value) return "";
  return Array.from(value).filter(character => {\n    const code = character.charCodeAt(0);\n    return code >= 32 && code !== 127;\n  }).join("").trim().slice(0, 128);
}

function normalize(value: string): string {
  return value.toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, " ").trim();
}
