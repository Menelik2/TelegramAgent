type UsageInput = { model: string; inputTokens: number; outputTokens: number };

const MODEL_RATES_USD_PER_MILLION: Record<string, { input: number; output: number }> = {
  "gpt-6-luna": { input: 0.10, output: 0.50 },
  "gpt-4o-mini": { input: 0.15, output: 0.60 },
  "gpt-4o": { input: 2.50, output: 10.00 }
};

export function estimateOpenAiCostUsd({ model, inputTokens, outputTokens }: UsageInput): number {
  const rates = MODEL_RATES_USD_PER_MILLION[model];
  if (!rates) return 0;
  const safeInput = Math.max(0, Math.floor(inputTokens));
  const safeOutput = Math.max(0, Math.floor(outputTokens));
  return Number(((safeInput * rates.input + safeOutput * rates.output) / 1_000_000).toFixed(8));
}

/**
 * Best-effort, privacy-preserving usage telemetry.
 * Only model name, token counts and estimated cost are stored; no prompts,
 * replies, Telegram identifiers or API credentials are persisted.
 */
export async function recordOpenAiUsage(input: UsageInput): Promise<void> {
  if (process.env.OPENAI_USAGE_LOGGING_ENABLED?.trim().toLowerCase() === "false") return;
  const base = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) return;

  const response = await fetch(base + "/rest/v1/agent_ai_usage", {
    method: "POST",
    signal: AbortSignal.timeout(5000),
    headers: {
      apikey: key,
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
      Prefer: "return=minimal"
    },
    body: JSON.stringify({
      provider: "openai",
      model: input.model,
      input_tokens: Math.max(0, Math.floor(input.inputTokens)),
      output_tokens: Math.max(0, Math.floor(input.outputTokens)),
      estimated_cost_usd: estimateOpenAiCostUsd(input)
    })
  });
  if (!response.ok) throw new Error("OpenAI usage telemetry could not be saved.");
}
