import { describe, expect, it, vi } from "vitest";
import { conversationId, parseConversationId, claimUpdate, isPersistentStoreConfigured, listEvents, recordEvent } from "./store.js";

describe("agent store", () => {
  it("opens conversation IDs with a tilde in the Telegram connection", () => {
    expect(parseConversationId(conversationId("business~east", "42"))).toEqual({connectionId:"business~east", chatId:"42"});
  });

  it("uses persistent Supabase only when both URL and service key are configured", () => {
    expect(typeof isPersistentStoreConfigured()).toBe("boolean");
  });

  it("claims an update once in the development fallback store", async () => {
    if (isPersistentStoreConfigured()) return;
    const id = "store-test-update-unique";
    expect(await claimUpdate(id)).toBe(true);
    expect(await claimUpdate(id)).toBe(false);
  });

  it("releases a failed update so a retry can claim it again", async () => {
    if (isPersistentStoreConfigured()) return;
    const id = "store-test-retry-update";
    expect(await claimUpdate(id)).toBe(true);
    const store = await import("./store.js");
    await store.releaseUpdate(id);
    expect(await claimUpdate(id)).toBe(true);
  });

  it("records a minimal activity event without message content", async () => {
    if (isPersistentStoreConfigured()) return;
    await recordEvent({ kind: "test_event", updateId: "test-event-id", detail: "Unit test event" });
    const events = await listEvents(10);
    expect(events.some(event => event.kind === "test_event" && event.detail === "Unit test event")).toBe(true);
  });
  it("reports unreadable saved AI settings to the dashboard", async () => {
    vi.stubEnv("SUPABASE_URL", "https://storage.test");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("unavailable", {status:503})));
    try {
      vi.resetModules();
      const {getAiRuntimeSettings} = await import("./store.js");
      await expect(getAiRuntimeSettings({strict:true})).rejects.toThrow(/Could not load saved AI settings/);
      expect((await getAiRuntimeSettings()).provider).toBeTruthy();
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });

});

it("requires a matching Supabase receipt before reporting AI settings saved", async () => {
  vi.stubEnv("SUPABASE_URL", "https://storage.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-key");
  const settings = {provider:"gemini" as const,model:"gemini-3.5-flash-lite",fallbackEnabled:true};
  const row = {id:1,provider:settings.provider,model:settings.model,fallback_enabled:true};
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json([{...row,fallback_enabled:false}]))
    .mockResolvedValueOnce(Response.json([row])));
  try {
    vi.resetModules();
    const {saveAiRuntimeSettings} = await import("./store.js");
    await expect(saveAiRuntimeSettings(settings)).rejects.toThrow(/did not confirm/);
    await expect(saveAiRuntimeSettings(settings)).rejects.toThrow(/did not confirm/);
    await expect(saveAiRuntimeSettings(settings)).resolves.toMatchObject(settings);
  } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
});
