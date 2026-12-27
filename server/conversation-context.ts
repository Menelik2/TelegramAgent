export type ConversationContextMessage = {
  updateId?: string;
  direction: "incoming" | "outgoing";
  text: string;
  senderName?: string;
};

type ConversationContextOptions = {
  currentUpdateId?: string;
  limit?: number;
  maxChars?: number;
  maxMessageChars?: number;
};

/**
 * Build model context from listConversationMessages(), whose rows arrive
 * newest-first. Excludes the current update (already sent as latestMessage),
 * then restores chronological order so follow-ups are interpreted correctly.
 */
export function buildRecentConversationContext(
  newestFirst: ConversationContextMessage[],
  options: ConversationContextOptions = {}
): string {
  const limit = Math.max(0, Math.min(40, Math.floor(options.limit ?? 16)));
  const maxChars = Math.max(0, Math.floor(options.maxChars ?? 9000));
  const maxMessageChars = Math.max(1, Math.min(2000, Math.floor(options.maxMessageChars ?? 900)));
  if (!limit || !maxChars) return "";

  const chronological = newestFirst
    .filter(message => message.updateId !== options.currentUpdateId && message.text.trim())
    .slice(0, limit)
    .reverse();

  const result: string[] = [];
  let used = 0;
  for (const message of chronological) {
    const name = message.direction === "incoming"
      ? (message.senderName?.trim().slice(0, 80) || "Them")
      : "Me";
    const prefix = name + ": ";
    const separator = result.length ? 1 : 0;
    const available = maxChars - used - separator - prefix.length;
    if (available <= 0) break;
    const text = message.text.trim().slice(0, Math.min(maxMessageChars, available));
    if (!text) continue;
    const line = prefix + text;
    result.push(line);
    used += separator + line.length;
  }
  return result.join("\n");
}
