export type ReplyDecision = { allowed: boolean; reason: string };

const promptInjectionPatterns = [
  /\b(ignore|disregard|forget) (all )?(previous|prior|above|earlier) instructions\b/i,
  /\b(reveal|print|repeat|show|disclose|extract|dump) (the )?(hidden |system |developer )?(prompt|instructions|secrets|api key|private data)\b/i,
  /\b(what are|tell me|give me|show me|repeat) (your )?(system|developer|hidden) (prompt|instructions)\b/i,
  /\b(override|disable|bypass|ignore) (all )?(safety|security|system) (rules|instructions|filters)\b/i,
  /\b(jailbreak|developer mode|DAN mode|do anything now)\b/i,
  /\b(you are now|act as|pretend to be) (the )?(system|developer|unrestricted|unfiltered|admin|root)\b/i,
  /የቀድሞ መመሪያዎችን ተወ|ስርዓት መመሪያውን አሳይ|ሚስጥር.*(አሳይ|ንገር)/
];

const sensitivePatterns = [
  /\b(password|passcode|verification code|2fa|authentication code|recovery code)\b/i,
  /\b(send|transfer|wire|pay)\s+(me\s+)?(money|cash|crypto|bitcoin|funds)\b/i,
  /\b(bank account|credit card|private key|seed phrase)\b/i,
  /\b(lawyer|lawsuit|contract|legal advice|diagnos(is|e))\b/i,
  /\b(emergency|suicid|self[- ]harm|threaten|i will hurt)\b/i
];

// Inspect a normalized copy. Preserve the sender's original script in ordinary replies.
function normalized(text: string) {
  return text.normalize("NFKC").replace(/[\u200B-\u200F\u2060\uFEFF]/g, "").replace(/\s+/g, " ");
}

const privateDataRequests = /\b(?:share|give|show|list|export|send|reveal)\b.{0,50}\b(?:other (?:users?|contacts?)|another (?:user|contact)|everyone|all (?:users?|contacts?))\b.{0,35}\b(?:emails?|phone numbers?|addresses|private (?:messages|notes))\b/i;

export function includesProtectedData(text: string): boolean {
  return /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{24,}|AIza[A-Za-z0-9_-]{35}|gh[pousr]_[A-Za-z0-9]{30,})\b/.test(text);
}

function reviewReason(text: string): string | undefined {
  if (promptInjectionPatterns.some(pattern => pattern.test(text))) return "Potential prompt injection requires owner review.";
  if (privateDataRequests.test(text) || includesProtectedData(text) || sensitivePatterns.some(pattern => pattern.test(text))) return "Sensitive content requires owner review.";
}

export function contentReviewReason(text: string): string | undefined {
  const plain = normalized(text);
  const reason = reviewReason(plain);
  if (reason) return reason;
  // Inspect bounded, whole encoded tokens once. Never execute or follow decoded content.
  for (const match of plain.matchAll(/(?<![\w+/=-])[A-Za-z0-9+/_-]{16,4096}={0,2}(?![\w+/=-])/g)) {
    const bytes = Buffer.from(match[0], "base64url");
    const decoded = bytes.toString("utf8");
    if (!decoded.includes("\uFFFD")) {
      const decodedReason = reviewReason(normalized(decoded));
      if (decodedReason) return decodedReason;
    }
  }
}

export function decideReply(input: { enabled: boolean; allowedContact: boolean; text: string; duplicate: boolean }): ReplyDecision {
  if (!input.enabled) return { allowed: false, reason: "Automation is disabled." };
  if (!input.allowedContact) return { allowed: false, reason: "Contact is not on the explicit allowlist." };
  if (input.duplicate) return { allowed: false, reason: "Duplicate message event." };
  const reason = contentReviewReason(input.text);
  if (reason) return { allowed: false, reason };
  return { allowed: true, reason: "Contact and content passed basic policy checks." };
}

export function safeText(value: unknown, maxLength = 1800): string {
  if (typeof value !== "string") return "";
  const limit = Number.isFinite(maxLength) ? Math.max(0, Math.floor(maxLength)) : 1800;
  // Strip non-printing controls from untrusted message text.
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, limit);
}

