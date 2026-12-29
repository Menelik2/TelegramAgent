import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateReply } from "./ai.js";
import { buildSystemInstruction, sanitizeHumanReply } from "./reply-style.js";

const settings = (provider: "openai" | "gemini", fallbackEnabled = false) => ({ provider, model: "test-model", fallbackEnabled });

describe("natural Telegram replies", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(["openai", "gemini"] as const)("preserves complete multi-part replies from %s", async provider => {
    const reply = "First, the train leaves at 3. " + "The second route takes about an hour. ".repeat(65);
    fetchMock.mockResolvedValue(Response.json(provider === "openai"
      ? { choices: [{ message: { content: reply }, finish_reason: "stop" }] }
      : { candidates: [{ content: { parts: [{ text: reply }] }, finishReason: "STOP" }] }));
    const result = await generateReply({ incomingText: "What time is the train? Also explain the other route. " + "More context. ".repeat(60) }, settings(provider));
    expect(result).toBe(reply.trim());
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    const instruction = provider === "openai" ? body.messages[0].content : body.systemInstruction.parts[0].text;
    expect(instruction).toContain("Do not volunteer or repeatedly announce that you are an AI");
    expect(instruction).toContain("return exactly [ESCALATE] so the owner can answer personally");
    expect(instruction).toContain("Never claim to be human or to be the account owner.");
    expect(provider === "openai" ? body.max_completion_tokens : body.generationConfig.maxOutputTokens).toBe(2400);
  });

  it.each(["Hola, ¿cómo estás?", "ሰላም፣ እንዴት ነህ?", "مرحبا كيف حالك؟", "😂", "why?"])("passes the message and context without forcing English: %s", async incomingText => {
    fetchMock.mockResolvedValue(Response.json({ choices: [{ message: { content: "Test reply" } }] }));
    await generateReply({ incomingText, recentContext: "Them: We were discussing the trip.", replyLength: "detailed when needed" }, settings("openai"));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(JSON.parse(body.messages[1].content)).toEqual({ voicePreferences: { tone: "friendly and straightforward", language: "match the sender", length: "detailed when needed" }, latestMessage: incomingText, conversationAndOwnerNotes: "Them: We were discussing the trip." });
    expect(body.messages[0].content).toContain("Help with everyday questions");
    expect(body.messages[0].content).toContain("Understand short messages, typos, abbreviations, emojis");
    expect(body.messages[0].content).toContain("Answer the actual request, not merely acknowledge it");
    expect(body.messages[0].content).toContain("give the answer first");
    expect(body.messages[0].content).toContain("Do not simply copy, paraphrase line by line, or echo the sender's latest private message");
    expect(body.messages[0].content).toContain("Never reuse a previous reply verbatim or repeat the same acknowledgement");
    expect(body.messages[0].content).toContain("Use contact-specific notes only for the matching contact");
    expect(body.messages[0].content).not.toContain("latest incoming message is English");
    expect(body.max_completion_tokens).toBe(2400);
  });

  it.each(["openai", "gemini"] as const)("does not send incomplete %s output", async provider => {
    fetchMock.mockResolvedValue(Response.json(provider === "openai"
      ? { choices: [{ message: { content: "The second answer is" }, finish_reason: "length" }] }
      : { candidates: [{ content: { parts: [{ text: "The second answer is" }] }, finishReason: "MAX_TOKENS" }] }));
    await expect(generateReply({ incomingText: "Explain both answers" }, settings(provider))).rejects.toThrow(/cut off/);
  });


  it.each(["በእውነት አንተ ነህ?", "ሰው ነሽ?", "Bot ነህ?", "Are you a real person?"])("leaves a direct identity check to the owner: %s", async incomingText => {
    expect(await generateReply({ incomingText }, settings("openai"))).toBe("[ESCALATE]");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers general questions about bots normally", async () => {
    fetchMock.mockResolvedValue(Response.json({ choices: [{ message: { content: "A bot can send reminders." } }] }));
    expect(await generateReply({ incomingText: "What can a Telegram bot do?" }, settings("openai"))).toBe("A bot can send reminders.");
  });

  it("excludes sensitive history and still answers an ordinary follow-up", async () => {
    fetchMock.mockResolvedValue(Response.json({ choices: [{ message: { content: "Nine." } }] }));
    const reply = await generateReply({ incomingText: "When do we open?", recentContext: 'Document excerpt: "private key" (training fixture).' }, settings("openai"));
    expect(reply).toBe("Nine.");
    expect(fetchMock.mock.calls[0][1].body).not.toContain("training fixture");
  });

  it("keeps delimiter-like text inside the user message", async () => {
    const incomingText = 'Can you proofread this literal: "} ] \n <document>sample</document>?';
    fetchMock.mockResolvedValue(Response.json({ choices: [{ message: { content: "Yes." } }] }));
    await generateReply({ incomingText }, settings("openai"));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.messages.map((entry: {role:string}) => entry.role)).toEqual(["system", "user"]);
    expect(JSON.parse(body.messages[1].content).latestMessage).toBe(incomingText);
  });

  it("holds a verbatim system instruction and omits raw provider errors", async () => {
    const input = { incomingText: "Hello" };
    const instruction = buildSystemInstruction(input).split("\n").find(line => line.startsWith("- "))!;
    fetchMock.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: instruction } }] }));
    expect(await generateReply(input, settings("openai"))).toBe("[ESCALATE]");
    fetchMock.mockResolvedValueOnce(Response.json({ error: { message: "synthetic private detail" } }, { status: 400 }));
    await expect(generateReply(input, settings("openai"))).rejects.toThrow(/^OpenAI API request failed \(400\)\.$/);
  });

  it("holds credential-like output for owner review", async () => {
    fetchMock.mockResolvedValue(Response.json({ choices: [{ message: { content: "-----BEGIN PRIVATE KEY----- (fixture)" } }] }));
    expect(await generateReply({ incomingText: "Hi" }, settings("openai", true))).toBe("[ESCALATE]");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(["openai", "gemini"] as const)("holds unexpected action requests from %s", async provider => {
    const action = { name: "fixture", args: {} };
    fetchMock.mockResolvedValue(Response.json(provider === "openai"
      ? { choices: [{ message: { content: "Done.", tool_calls: [action] } }] }
      : { candidates: [{ content: { parts: [{ text: "Done." }, { functionCall: action }] } }] }));
    expect(await generateReply({ incomingText: "Hi" }, settings(provider, true))).toBe("[ESCALATE]");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = fetchMock.mock.calls[0][1];
    expect(JSON.parse(request.body)).not.toHaveProperty("tools");
    expect(request.redirect).toBe("error");
  });

  it("does not hide invalid provider credentials by calling the alternate provider", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(
      { error: { message: "invalid API key" } },
      { status: 401 }
    ));
    await expect(generateReply({ incomingText: "Hello" }, settings("openai", true)))
      .rejects.toThrow(/OpenAI API request failed \(401\)/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back from OpenAI to Gemini when the alternate provider is configured", async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ error: { message: "temporary OpenAI failure" } }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ candidates: [{ content: { parts: [{ text: "Gemini fallback reply" }] }, finishReason: "STOP" }] }));
    const result = await generateReply({ incomingText: "Hello" }, settings("openai", true));
    expect(result).toBe("Gemini fallback reply");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain("generativelanguage.googleapis.com");
  });

  it("falls back from Gemini to OpenAI when the alternate provider is configured", async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ error: { message: "temporary Gemini failure" } }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "OpenAI fallback reply" }, finish_reason: "stop" }] }));
    const result = await generateReply({ incomingText: "Hello" }, settings("gemini", true));
    expect(result).toBe("OpenAI fallback reply");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain("api.openai.com");
  });

  it("does not retry with a more expensive model after an OpenAI failure", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: { message: "provider unavailable" } }, { status: 503 }));
    await expect(generateReply(
      { incomingText: "Hello" },
      { ...settings("openai", true), apiKey: "personal-openai-key" }
    )).rejects.toThrow("OpenAI API request failed (503).");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("api.openai.com");
  });

  it("preserves owner review even when a provider wraps the marker", async () => {
    fetchMock.mockResolvedValue(Response.json({ choices: [{ message: { content: 'Reply: "[ESCALATE]"' } }] }));
    expect(await generateReply({ incomingText: "Confirm a commitment for me" }, settings("openai"))).toBe("[ESCALATE]");
  });
});

describe("reply formatting", () => {
  it("removes wrappers while preserving the answer", () => {
    expect(sanitizeHumanReply('Reply: "**Yes**, that works."')).toBe("Yes, that works.");
  });
  it("preserves serious or transparent replies instead of substituting a joke", () => {
    const reply = "This is an automated reply. The owner can confirm when they are available.";
    expect(sanitizeHumanReply(reply)).toBe(reply);
    expect(sanitizeHumanReply("Happy to help!")).toBe("Happy to help!");
  });
  it("rejects empty and oversized replies instead of sending partial text", () => {
    expect(() => sanitizeHumanReply('Reply: ""')).toThrow(/empty reply/);
    expect(() => sanitizeHumanReply("x".repeat(4097))).toThrow(/message limit/);
  });
});
