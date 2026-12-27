import { describe, expect, it } from "vitest";
import { buildRecentConversationContext, type ConversationContextMessage } from "./conversation-context.js";
import { selectRelevantMemories } from "./agent-context.js";
import { buildSystemInstruction, buildUserPrompt } from "./reply-style.js";

describe("multi-message conversation scenarios", () => {
  it("resolves a short follow-up using the latest exchange and relevant memory", () => {
    const historyNewestFirst: ConversationContextMessage[] = [
      { updateId: "3", direction: "incoming", senderName: "Mimi", text: "And tomorrow?" },
      { updateId: "2", direction: "outgoing", text: "Today is fully booked. I can meet at 3 PM on Friday." },
      { updateId: "1", direction: "incoming", senderName: "Mimi", text: "Can we meet today?" }
    ];
    const context = buildRecentConversationContext(historyNewestFirst, { currentUpdateId: "3" });
    const memories = selectRelevantMemories([
      "The owner usually replies in Amharic.",
      "The owner is building a movie discovery website.",
      "The owner prefers concise replies.",
      "The owner uses PostgreSQL for projects.",
      "Mimi prefers meeting after 2 PM.",
      "Mimi is allergic to peanuts."
    ], "And tomorrow after 2 PM?", 8);
    const prompt = JSON.parse(buildUserPrompt({
      incomingText: "And tomorrow after 2 PM?",
      recentContext: [
        "Earlier conversation (oldest to newest):\n" + context,
        "Relevant owner-approved notes:\n" + memories.join("\n")
      ].join("\n\n")
    }));

    expect(context).toBe(
      "Mimi: Can we meet today?\nMe: Today is fully booked. I can meet at 3 PM on Friday."
    );
    expect(memories).toContain("Mimi prefers meeting after 2 PM.");
    expect(memories).not.toContain("Mimi is allergic to peanuts.");
    expect(prompt.latestMessage).toBe("And tomorrow after 2 PM?");
    expect(prompt.conversationAndOwnerNotes).toContain("Mimi: Can we meet today?");
    expect(prompt.conversationAndOwnerNotes).toContain("Me: Today is fully booked.");
    expect(prompt.conversationAndOwnerNotes).toContain("Mimi prefers meeting after 2 PM.");
  });

  it("provides the previous assistant reply so a repeated answer can be avoided", () => {
    const historyNewestFirst: ConversationContextMessage[] = [
      { updateId: "4", direction: "incoming", senderName: "Mimi", text: "Why is Friday better?" },
      { updateId: "3", direction: "outgoing", text: "Friday gives us more time." },
      { updateId: "2", direction: "incoming", senderName: "Mimi", text: "Can we meet tomorrow?" },
      { updateId: "1", direction: "outgoing", text: "Friday gives us more time." }
    ];
    const context = buildRecentConversationContext(historyNewestFirst, { currentUpdateId: "4" });
    const instruction = buildSystemInstruction({ incomingText: "Why is Friday better?", recentContext: context });

    expect(context.match(/Me: Friday gives us more time\./g)).toHaveLength(2);
    expect(instruction).toContain("Never reuse a previous reply verbatim");
    expect(instruction).toContain("Check the recent outgoing messages before drafting");
  });

  it("keeps Amharic follow-up context in Ge'ez script", () => {
    const historyNewestFirst: ConversationContextMessage[] = [
      { updateId: "2", direction: "incoming", senderName: "ሚሚ", text: "ነገስ?" },
      { updateId: "1", direction: "outgoing", text: "ዛሬ ጊዜ የለኝም። ነገ እንችላለን።" }
    ];
    const context = buildRecentConversationContext(historyNewestFirst, { currentUpdateId: "2" });
    expect(context).toBe("Me: ዛሬ ጊዜ የለኝም። ነገ እንችላለን።");
    expect(buildSystemInstruction({ incomingText: "ነገስ?", recentContext: context }))
      .toContain("For Amharic, use fluent, natural everyday phrasing in Ge'ez script");
  });
});
