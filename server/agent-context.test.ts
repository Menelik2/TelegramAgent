import { describe, expect, it } from "vitest";
import { selectRelevantMemories } from "./agent-context.js";

describe("selectRelevantMemories", () => {
  it("keeps a small baseline and prioritizes memories relevant to the latest message", () => {
    const memories = [
      "Prefers concise replies.",
      "Usually writes in Amharic.",
      "Works on TelegramAgent.",
      "Prefers direct explanations.",
      "Has a dog named Beki.",
      "Uses PostgreSQL for projects."
    ];
    expect(selectRelevantMemories(memories, "How should I improve TelegramAgent PostgreSQL memory?", 5))
      .toEqual([
        "Prefers concise replies.",
        "Usually writes in Amharic.",
        "Works on TelegramAgent.",
        "Prefers direct explanations.",
        "Uses PostgreSQL for projects."
      ]);
  });

  it("handles Amharic terms without requiring Latin transliteration", () => {
    const memories = ["በአማርኛ መልስ ይመርጣል", "Prefers concise replies."];
    expect(selectRelevantMemories(memories, "አማርኛ", 2)[0]).toBe(memories[0]);
  });

  it("bounds count and total context size", () => {
    const memories = Array.from({ length: 30 }, (_, i) => "project memory " + i + " x".repeat(100));
    const selected = selectRelevantMemories(memories, "project memory", 20, 900);
    expect(selected.length).toBeLessThanOrEqual(12);
    expect(selected.join("\n").length).toBeLessThanOrEqual(900);
  });

  it("returns no entries when limit is zero", () => {
    expect(selectRelevantMemories(["A useful note"], "useful", 0)).toEqual([]);
  });
});
