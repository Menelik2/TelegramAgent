export type ContactNoteRecord = { senderId: string; note: string };

/** Return only the note belonging to the exact Telegram sender. */
export function contactNoteForSender(contacts: ContactNoteRecord[], senderId: string): string {
  return contacts.find(contact => contact.senderId === senderId)?.note.slice(0, 200) || "";
}
const languageNames: Record<string, string> = {
  english: "English",
  amharic: "Amharic",
  "afaan oromoo": "Afaan Oromoo",
  oromo: "Afaan Oromoo",
  tigrinya: "Tigrinya",
  arabic: "Arabic",
  french: "French",
  spanish: "Spanish"
};

/**
 * Learn only narrow, explicitly stated communication preferences.
 * Never retain the original message or infer preferences from ordinary disclosures.
 */
export function extractExplicitCommunicationPreference(message: string): string | null {
  const value = message.trim().toLocaleLowerCase();
  if (!value || value.length > 500) return null;

  const language = Object.keys(languageNames)
    .sort((a, b) => b.length - a.length)
    .find(name => {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?:please\\s+)?(?:reply|respond|speak|talk)(?:\\s+to\\s+me)?\\s+in\\s+${escaped}\\b`).test(value) ||
        new RegExp(`\\b(?:i\\s+)?prefer(?:\\s+that\\s+you)?\\s+(?:reply|respond|speak|talk)(?:\\s+to\\s+me)?\\s+in\\s+${escaped}\\b`).test(value);
    });
  if (language) return `Prefers replies in ${languageNames[language]}.`;
  if (/በአማርኛ\s*(?:መልስልኝ|አናግረኝ|ተናገርልኝ)/u.test(message)) {
    return "Prefers replies in Amharic.";
  }

  const lengthMatch = value.match(/(?:please\s+)?(?:keep|make)\s+(?:your\s+)?(?:replies|answers|messages)\s+(?:very\s+)?(short|brief|concise|detailed|thorough)\b/) ||
    value.match(/\bi\s+prefer\s+(?:very\s+)?(short|brief|concise|detailed|thorough)\s+(?:replies|answers|messages)\b/);
  if (lengthMatch) {
    const detail = /detailed|thorough/.test(lengthMatch[1]) ? "detailed" : "concise";
    return `Prefers ${detail} replies.`;
  }
  return null;
}

/** Merge a normalized preference without replacing owner-written contact notes. */
export function mergeContactPreference(existingNote: string, preference: string): string {
  const existing = existingNote.trim();
  if (existing.toLocaleLowerCase().includes(preference.toLocaleLowerCase())) return existing;
  const next = existing ? `${existing} ${preference}` : preference;
  // If there is no room, preserve the existing owner note rather than truncating it.
  return next.length <= 200 ? next : existing;
}
