import { describe, expect, it } from "vitest";
import { estimateOpenAiCostUsd } from "./ai-usage.js";

describe("OpenAI usage cost estimates", () => {
  it("estimates GPT-6 Luna input and output costs", () => {
    expect(estimateOpenAiCostUsd({ model: "gpt-6-luna", inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(0.6);
  });

  it("estimates gpt-4o-mini input and output costs", () => {
    expect(estimateOpenAiCostUsd({ model: "gpt-4o-mini", inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(0.75);
  });

  it("estimates gpt-4o input and output costs", () => {
    expect(estimateOpenAiCostUsd({ model: "gpt-4o", inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(12.5);
  });

  it("clamps invalid negative token counts to zero", () => {
    expect(estimateOpenAiCostUsd({ model: "gpt-4o-mini", inputTokens: -100, outputTokens: 0 })).toBe(0);
  });

  it("does not invent a price for unknown models", () => {
    expect(estimateOpenAiCostUsd({ model: "unknown-model", inputTokens: 1000, outputTokens: 1000 })).toBe(0);
  });
});
