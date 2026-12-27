import { describe, expect, it } from "vitest";
import { buildRecentConversationContext } from "./conversation-context.js";

describe("buildRecentConversationContext", () => {
  it("uses the newest messages and restores oldest-to-newest order", () => {
    const history = [
      { updateId: "5", direction: "incoming" as const, senderName: "Mimi", text: "What about tomorrow?" },
      { updateId: "4", direction: "outgoing" as const, text: "Today is fully booked." },
      { updateId: "3", direction: "incoming" as const, senderName: "Mimi", text: "Can we meet today?" },
      { updateId: "2", direction: "outgoing" as const, text: "Hello." }
    ];
    expect(buildRecentConversationContext(history, { limit: 2 })).toBe(
      "Me: Today is fully booked.\nMimi: What about tomorrow?"
    );
  });

  it("excludes the current update because it is passed separately", () => {
    const history = [
      { updateId: "current", direction: "incoming" as const, text: "Latest question" },
      { updateId: "previous", direction: "outgoing" as const, text: "Earlier answer" }
    ];
    expect(buildRecentConversationContext(history, { currentUpdateId: "current" }))
      .toBe("Me: Earlier answer");
  });

  it("limits message count, individual message size, and total context size", () => {
    const history = Array.from({ length: 30 }, (_, index) => ({
      updateId: String(index),
      direction: "incoming" as const,
      senderName: "Contact",
      text: "message " + (29 - index) + " " + "x".repeat(3000)
    }));
    const context = buildRecentConversationContext(history, {
      limit: 3,
      maxChars: 700,
      maxMessageChars: 100
    });
    expect(context.split("\n")).toHaveLength(3);
    expect(context.length).toBeLessThanOrEqual(700);
    expect(context).toContain("message 27");
    expect(context).toContain("message 29");
    expect(context).not.toContain("message 26");
  });

  it("returns an empty context for zero limits", () => {
    expect(buildRecentConversationContext([
      { direction: "incoming", text: "Hello" }
    ], { limit: 0 })).toBe("");
  });
});
