import { contentReviewReason, includesProtectedData } from "./policy.js";
import { operationSignal } from "./operation-deadline.js";
import { type ReplyInput, buildSystemInstruction, buildUserPrompt, sanitizeHumanReply, replyTokenBudget } from "./reply-style.js";
import { getAiRuntimeSettings } from "./store.js";
import { recordOpenAiUsage } from "./ai-usage.js";

/**
 * AI providers for Telegram auto-replies.
 * Goal: replies should feel like a real person — clear, warm, useful, never chatbot-like.
 *
 *   AI_PROVIDER=openai   + OPENAI_API_KEY  (+ OPENAI_MODEL=gpt-4o-mini recommended)
 *   AI_PROVIDER=gemini   + GEMINI_API_KEY  (+ GEMINI_MODEL=gemini-3.5-flash-lite)
 */
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_OPENAI_MODEL = "gpt-6-luna";

type GeminiResponse = {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean; functionCall?: unknown; executableCode?: unknown; codeExecutionResult?: unknown }> }; finishReason?: string }>;
};

type OpenAiResponse = {
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  choices?: Array<{ message?: { content?: string; tool_calls?: unknown; function_call?: unknown }; finish_reason?: string }>;
};

function providerName(): "openai" | "gemini" {
  const raw = (process.env.AI_PROVIDER || "").trim().toLowerCase();
  if (raw === "openai" || raw === "gpt" || raw === "chatgpt") return "openai";
  if (process.env.OPENAI_API_KEY?.trim() && !process.env.GEMINI_API_KEY?.trim()) return "openai";
  return "gemini";
}

export function isAiConfigured(): boolean {
  return Boolean(process.env.OPENAI_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim());
}

export function getAiProviderLabel(): string {
  const p = providerName();
  if (p === "openai") return process.env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL;
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

export class AiQuotaError extends Error {
  readonly status = 429;
  constructor(message: string) {
    super(message);
    this.name = "AiQuotaError";
  }
}

async function generateWithOpenAI(input: {
  incomingText: string;
  recentContext?: string;
  tone?: string;
  language?: string;
  replyLength?: string;
}, selectedModel?: string, keyOverride?: string): Promise<string> {
  const apiKey = keyOverride || process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error("OPENAI_API_KEY is not configured.");
  const model = selectedModel || process.env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL;
  const maxTokens = replyTokenBudget(input);

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST", redirect: "error", signal: operationSignal(30000),
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + apiKey
    },
    body: JSON.stringify({
      model,
      temperature: 0.75,
      reasoning_effort: "none",
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: buildSystemInstruction({ ...input, incomingText: input.incomingText }) },
        { role: "user", content: buildUserPrompt(input) }
      ]
    })
  });

  const result = await response.json().catch(() => ({})) as OpenAiResponse;
  if (!response.ok) {
    if (response.status === 429) {
      throw new AiQuotaError(
        `OpenAI quota/rate limit for model "${model}". Check billing at https://platform.openai.com/usage.`
      );
    }
    throw new Error(`OpenAI API request failed (${response.status}).`);
  }

  // Usage telemetry contains token counts only; message content and credentials are never stored.
  if (result.usage) {
    void recordOpenAiUsage({
      model,
      inputTokens: result.usage.prompt_tokens || 0,
      outputTokens: result.usage.completion_tokens || 0
    }).catch(() => undefined);
  }

  const choice = result.choices?.[0];
  if (choice?.finish_reason === "length") throw new Error("OpenAI reply was cut off; no partial reply was sent.");
  if (choice?.message?.tool_calls || choice?.message?.function_call || choice?.finish_reason === "tool_calls" || choice?.finish_reason === "function_call") return "[ESCALATE]";
  const text = (choice?.message?.content || "").trim();
  if (!text) throw new Error("OpenAI returned an empty reply.");
  if (text.trim() === "[ESCALATE]") return "[ESCALATE]";
  return checkedReply(text, input);
}

async function generateWithGemini(input: {
  incomingText: string;
  recentContext?: string;
  tone?: string;
  language?: string;
  replyLength?: string;
}, selectedModel?: string, keyOverride?: string): Promise<string> {
  const apiKey = keyOverride || process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error("GEMINI_API_KEY is not configured.");
  const model = selectedModel || process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: "POST", redirect: "error", signal: operationSignal(30000),
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: buildSystemInstruction({ ...input, incomingText: input.incomingText }) }] },
        contents: [{ role: "user", parts: [{ text: buildUserPrompt(input) }] }],
        generationConfig: {
          temperature: 0.75,
          maxOutputTokens: replyTokenBudget(input)
        }
      })
    }
  );

  const result = await response.json().catch(() => ({})) as GeminiResponse;
  if (!response.ok) {
    if (response.status === 429) {
      throw new AiQuotaError(
        `Gemini quota exceeded for model "${model}". ` +
          `Use GEMINI_MODEL=gemini-3.5-flash-lite or switch AI_PROVIDER=openai.`
      );
    }
    throw new Error(`Gemini API request failed (${response.status}).`);
  }

  if (result.candidates?.[0]?.finishReason === "MAX_TOKENS") throw new Error("Gemini reply was cut off; no partial reply was sent.");
  const parts = result.candidates?.[0]?.content?.parts || [];
  if (parts.some(part => part.functionCall || part.executableCode || part.codeExecutionResult)) return "[ESCALATE]";
  const text = parts.filter(part => !part.thought)
    .map((part) => part.text || "")
    .join("")
    .trim() || "";

  if (!text) throw new Error("Gemini returned an empty reply.");
  if (text.trim() === "[ESCALATE]") return "[ESCALATE]";
  return checkedReply(text, input);
}

function checkedReply(text: string, input: ReplyInput): string {
  const reply = sanitizeHumanReply(text);
  if (includesProtectedData(reply)) return "[ESCALATE]";
  const instructions = buildSystemInstruction(input).split("\n").filter(line => line.startsWith("- "));
  if (instructions.some(line => reply.includes(line.slice(2)))) return "[ESCALATE]";
  return reply;
}

async function runProvider(
  provider: "gemini" | "openai",
  input: {
    incomingText: string;
    recentContext?: string;
    tone?: string;
    language?: string;
    replyLength?: string;
  },
  model: string,
  keyOverride?: string
): Promise<string> {
  if (provider === "openai") {
    if (!(keyOverride || process.env.OPENAI_API_KEY?.trim())) throw new Error("The selected OpenAI provider requires OPENAI_API_KEY on the server.");
    return generateWithOpenAI(input, model, keyOverride);
  }
  if (!(keyOverride || process.env.GEMINI_API_KEY?.trim())) throw new Error("GEMINI_API_KEY is not configured.");
  return generateWithGemini(input, model, keyOverride);
}

function shouldAttemptFallback(error: unknown): boolean {
  if (error instanceof AiQuotaError) return true;
  if (error instanceof TypeError) return true; // fetch/network failure
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) return true;
  const message = error instanceof Error ? error.message : String(error);
  const status = message.match(/API request failed \((\d{3})\)/)?.[1];
  if (!status) return false;
  const code = Number(status);
  // Do not hide invalid credentials, unsupported models, or malformed requests
  // by making a second provider call. Retry only transient/rate-limit responses.
  return code === 408 || code === 409 || code === 425 || code === 429 || code >= 500;
}

export async function generateReply(input: {
  incomingText: string;
  recentContext?: string;
  tone?: string;
  language?: string;
  replyLength?: string;
}, overrideSettings?: { provider: "gemini" | "openai"; model: string; fallbackEnabled?: boolean; apiKey?: string }): Promise<string> {
  // Common standalone identity checks can go to the owner without a provider call.
  const question = input.incomingText.trim().replace(/[?？፧።.!]+$/u, "").trim();
  if (/^(?:are you (?:really )?(?:human|(?:a |an )?(?:real person|human|bot|ai))|is (?:this|that) really you|(?:ሰው|ቦት|ሮቦት|ai|bot) (?:ነህ|ነሽ)|በእውነት (?:አንተ ነህ|አንቺ ነሽ))$/iu.test(question)) return "[ESCALATE]";
  if (contentReviewReason(input.incomingText)) return "[ESCALATE]";
  // Exclude flagged optional context without blocking later ordinary messages in the chat.
  function screened(value?: string) {
    return value && !contentReviewReason(value) ? value : undefined;
  }
  input = {
    ...input,
    recentContext: screened(input.recentContext),
    tone: screened(input.tone),
    language: screened(input.language),
    replyLength: screened(input.replyLength)
  };
  const settings = overrideSettings || await getAiRuntimeSettings().catch(() => ({
    provider: (process.env.AI_PROVIDER?.trim().toLowerCase() === "openai" ? "openai" : "gemini") as "openai" | "gemini",
    model: process.env.AI_PROVIDER?.trim().toLowerCase() === "openai"
      ? (process.env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL)
      : (process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL),
    fallbackEnabled: true
  }));
  const provider = settings.provider;
  const model = settings.model;

  try {
    return await runProvider(provider, input, model, overrideSettings?.apiKey);
  } catch (primaryError) {
    if (settings.fallbackEnabled !== true || !shouldAttemptFallback(primaryError)) throw primaryError;

    // A user-supplied provider key belongs only to that provider. Never send it
    // to another vendor; in that case, retain the existing OpenAI model fallback.
    const hasPersonalKey = Boolean(overrideSettings?.apiKey);
    const alternateProvider = provider === "openai" ? "gemini" : "openai";
    const alternateKey = alternateProvider === "openai"
      ? process.env.OPENAI_API_KEY?.trim()
      : process.env.GEMINI_API_KEY?.trim();

    if (!hasPersonalKey && alternateKey) {
      const alternateModel = alternateProvider === "openai"
        ? (process.env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL)
        : (process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL);
      try {
        return await runProvider(alternateProvider, input, alternateModel);
      } catch (fallbackError) {
        throw new Error("Selected AI provider and alternate provider both failed. " +
          (fallbackError instanceof Error ? fallbackError.message : "Fallback provider unavailable."));
      }
    }

    // If only an OpenAI key is available, try the other standard OpenAI model.
    if (provider === "openai") {
      const fallbackModel = model === "gpt-6-luna" ? "gpt-4o" : "gpt-6-luna";
      try {
        return await runProvider("openai", input, fallbackModel, overrideSettings?.apiKey);
      } catch (fallbackError) {
        throw new Error("Selected AI model and automatic fallback both failed. " +
          (fallbackError instanceof Error ? fallbackError.message : "Fallback model unavailable."));
      }
    }

    throw primaryError;
  }
}
