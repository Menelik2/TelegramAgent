import { describe, expect, it } from "vitest";
import { contactNoteForSender, extractExplicitCommunicationPreference, mergeContactPreference } from "./contact-preferences.js";

describe("explicit contact preference learning", () => {
  it("keeps saved notes isolated to the exact contact", () => {
    const contacts = [
      { senderId: "111", note: "Prefers replies in Amharic." },
      { senderId: "222", note: "Prefers concise replies." }
    ];
    expect(contactNoteForSender(contacts, "111")).toBe("Prefers replies in Amharic.");
    expect(contactNoteForSender(contacts, "222")).toBe("Prefers concise replies.");
    expect(contactNoteForSender(contacts, "333")).toBe("");
  });

  it("learns a clearly stated language preference without retaining the original message", () => {
    expect(extractExplicitCommunicationPreference("Please reply to me in Amharic from now on."))
      .toBe("Prefers replies in Amharic.");
  });

  it("supports an explicit Amharic-language request", () => {
    expect(extractExplicitCommunicationPreference("በአማርኛ መልስልኝ"))
      .toBe("Prefers replies in Amharic.");
  });

  it("learns concise or detailed reply preferences", () => {
    expect(extractExplicitCommunicationPreference("Please keep your answers short."))
      .toBe("Prefers concise replies.");
    expect(extractExplicitCommunicationPreference("I prefer detailed answers."))
      .toBe("Prefers detailed replies.");
  });

  it("does not turn personal disclosures into saved memories", () => {
    expect(extractExplicitCommunicationPreference("I am worried about my health and family.")).toBeNull();
    expect(extractExplicitCommunicationPreference("My address is 12 Example Street.")).toBeNull();
    expect(extractExplicitCommunicationPreference("I had a difficult day.")).toBeNull();
  });

  it("preserves existing owner notes and avoids duplicate preferences", () => {
    expect(mergeContactPreference("Work colleague; prefers formal tone.", "Prefers replies in Amharic."))
      .toBe("Work colleague; prefers formal tone. Prefers replies in Amharic.");
    expect(mergeContactPreference("Prefers replies in Amharic.", "Prefers replies in Amharic."))
      .toBe("Prefers replies in Amharic.");
  });

  it("does not truncate or overwrite an existing note when the limit is reached", () => {
    const existing = "x".repeat(195);
    expect(mergeContactPreference(existing, "Prefers concise replies.")).toBe(existing);
  });
});
