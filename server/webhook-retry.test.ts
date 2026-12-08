import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

let generateReply: typeof import("./ai.js")["generateReply"];
vi.mock("./ai.js", async original => ({ ...await original<typeof import("./ai.js")>(), generateReply: vi.fn() }));
const nativeFetch = globalThis.fetch;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let server: Server, base: string;
let store: typeof import("./store.js");
let claimed = new Set<string>();
let messages: Array<Record<string, unknown>> = [];
let failPreferences = false, failContacts = false, claimStatus = 200, failMessage = false;
let memoryEnabled = false;
let notes: Array<{ id: number; memory: string; enabled: boolean }> = [];
let sends = 0, enabled = false, allowed = false, uncertain = false, rejected = false;
const incoming = { update_id: 71001, message: { message_id: 88, chat: { type: "private", id: 42 }, from: { id: 42 }, text: "Hello" } };
const webhook = (secret = "test-secret") => nativeFetch(base + "/api/telegram/webhook", {
  method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret }, body: JSON.stringify(incoming)
});
beforeAll(async () => {
  vi.stubEnv("VERCEL", "1"); vi.stubEnv("MULTI_USER_ENABLED", "false");
  vi.stubEnv("SUPABASE_URL", "https://storage.test"); vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
  vi.stubEnv("DASHBOARD_API_TOKEN", "admin-test");
  vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "test-secret"); vi.stubEnv("TELEGRAM_BOT_TOKEN", "test-token");
  vi.stubEnv("TELEGRAM_ALLOWED_USER_IDS", "42"); vi.stubEnv("REPLY_DELAY_MS_MIN", "0"); vi.stubEnv("REPLY_DELAY_MS_MAX", "0");
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.hostname === "api.telegram.org") {
      if (url.pathname.endsWith("sendChatAction")) return json({ ok: true });
      if (url.pathname.endsWith("sendMessage")) {
        sends++; if (uncertain) throw new Error("Connection lost after request");
        return rejected ? json({ ok: false, description: "Rate limited" }, 429) : json({ ok: true });
      }
      throw new Error("Unexpected Telegram method");
    }
    if (url.hostname !== "storage.test") throw new Error("Unexpected network");
    const table = url.pathname.split("/").at(-1);
    if (table === "telegram_updates") {
      if (claimStatus !== 200) return json({ code: "42P01" }, claimStatus);
      if (init.method === "DELETE") { claimed.delete(url.searchParams.get("update_id")!.slice(3)); return json([]); }
      const id = JSON.parse(String(init.body)).update_id;
      if (claimed.has(id)) return json({ code: "23505" }, 409);
      claimed.add(id); return json([]);
    }
    if (table === "agent_owner_settings") return json([{ owner_user_ids: ["1"] }]);
    if (table === "agent_contacts") return failContacts ? json({}, 503) : json([{ sender_id: "42", enabled: allowed, note: "Prefers morning calls" }]);
    if (table === "agent_preferences") return failPreferences ? json({}, 503) : json([{ automation_enabled: enabled, memory_enabled: memoryEnabled }]);
    if (table === "agent_memories") {
      const id = url.searchParams.get("id");
      if (init.method === "PATCH") {
        const note = notes.find(n => id === "eq." + n.id);
        if (note) Object.assign(note, JSON.parse(String(init.body)));
        return json(note ? [{id: note.id}] : []);
      }
      let result = notes;
      if (id?.startsWith("lt.")) result = result.filter(n => n.id < Number(id.slice(3)));
      if (url.searchParams.get("enabled") === "eq.true") result = result.filter(n => n.enabled);
      return json(result.slice(0, Number(url.searchParams.get("limit"))));
    }
    if (table === "agent_events") return json([]);
    if (table === "agent_messages") {
      if (failMessage) return json({}, 503);
      if (init.method === "POST") {
        const row = JSON.parse(String(init.body));
        if (messages.some(m => m.update_id === row.update_id && m.direction === row.direction)) return json({ code: "23505" }, 409);
        messages.push(row); return json([]);
      }
      return json(messages.filter(m => ["update_id", "direction", "business_connection_id", "chat_id"].every(k => !url.searchParams.has(k) || String(m[k]) === url.searchParams.get(k)!.slice(3))));
    }
    throw new Error("Unexpected table " + table);
  }));
  generateReply = (await import("./ai.js")).generateReply;
  store = await import("./store.js");
  server = createServer((await import("./index.js")).default);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => { notes = []; claimed = new Set(); messages = []; failPreferences = failContacts = failMessage = false; claimStatus = 200; sends = 0; enabled = allowed = uncertain = rejected = memoryEnabled = false; vi.mocked(generateReply).mockReset().mockResolvedValue("Hello back"); });
afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
});
describe("legacy webhook retry recovery", () => {
  it.each([false, true])("handles a first message with saved memories set to %s", async useMemory => {
    enabled = allowed = true;
    memoryEnabled = useMemory;
    expect(await (await webhook()).json()).toMatchObject({ sent: true });
    const input = vi.mocked(generateReply).mock.calls[0][0];
    expect(input.incomingText).toBe("Hello");
    expect(input.recentContext).toContain("No earlier conversation history is available");
    expect(input.recentContext?.includes("Prefers morning calls")).toBe(useMemory);
  });
  it("uses edited, enabled workspace notes and excludes paused notes from replies", async () => {
    notes = [{id:2, memory:"Closed Fridays", enabled:true}, {id:1, memory:"Old opening time", enabled:true}];
    const patch = (id: number, body: unknown, token = "admin-test") => nativeFetch(base + "/api/agent/memories/" + id, {
      method: "PATCH", headers: {"x-dashboard-token":token,"content-type":"application/json"}, body: JSON.stringify(body)
    });
    expect((await patch(1, {enabled:false}, "bad")).status).toBe(401);
    expect((await patch(1, {enabled:"false"})).status).toBe(400);
    expect((await patch(42, {enabled:false})).status).toBe(404);
    expect((await patch(2, {enabled:false})).status).toBe(200);
    expect((await patch(1, {memory:"Open at nine"})).status).toBe(200);
    memoryEnabled = enabled = allowed = true;
    expect((await webhook()).status).toBe(200);
    const { recentContext } = vi.mocked(generateReply).mock.calls[0][0];
    expect(recentContext).toContain("Open at nine");
    expect(recentContext).not.toContain("Closed Fridays");
    expect(recentContext).not.toContain("Old opening time");
  });
  it("pages stored memories without skipping the first note on the next page", async () => {
    notes = Array.from({length:102}, (_, i) => ({id:102-i, memory:"Note", enabled:true}));
    const list = (query: string) => nativeFetch(base + "/api/agent/memories" + query, {headers:{"x-dashboard-token":"admin-test"}});
    const first = await (await list("")).json();
    expect(first.memories).toHaveLength(100);
    expect(first.nextBefore).toBe(3);
    const next = await (await list("?before=3")).json();
    expect(next.memories.map((n: {id:number}) => n.id)).toEqual([2,1]);
    expect(next.nextBefore).toBeNull();
  });
  it("authenticates dashboard sessions even when preference storage is down", async () => {
    failPreferences = true;
    expect((await nativeFetch(base + "/api/agent/session")).status).toBe(401);
    const session = await nativeFetch(base + "/api/agent/session", {headers: {"x-dashboard-token": "admin-test"}});
    expect(await session.json()).toEqual({authenticated: true});
    expect((await (await nativeFetch(base + "/api/status")).json()).automationEnabled).toBeNull();
  });
  it("changes permission without writing a blank contact note", async () => {
    const response = await nativeFetch(base + "/api/agent/contacts/42", {
      method: "PUT", headers: {"x-dashboard-token":"admin-test","content-type":"application/json"},
      body: JSON.stringify({enabled:true})
    });
    expect(response.status).toBe(200);
    const write = [...vi.mocked(fetch).mock.calls].reverse().find(([url, init]) =>
      String(url).includes("agent_contacts?on_conflict") && init?.method === "POST"
    );
    const saved = JSON.parse(String(write?.[1]?.body));
    expect(saved.enabled).toBe(true);
    expect(saved).not.toHaveProperty("note");
  });
  it("recovers from an outage after saving the incoming copy, without a duplicate-insert 503 loop", async () => {
    failPreferences = true;
    expect((await webhook()).status).toBe(503);
    expect(messages).toHaveLength(1); expect(claimed.size).toBe(0);
    failPreferences = false;
    expect((await webhook()).status).toBe(200);
    expect(messages).toHaveLength(1);
    expect(await (await webhook()).json()).toMatchObject({ duplicate: true });
    expect(sends).toBe(0);
  });
  it("keeps a failed message write retryable", async () => {
    failMessage = true; expect((await webhook()).status).toBe(503);
    expect(claimed.size).toBe(0); expect(messages).toHaveLength(0);
    failMessage = false; expect((await webhook()).status).toBe(200);
    expect(messages).toHaveLength(1);
  });
  it("does not accept a missing deduplication table or start processing", async () => {
    claimStatus = 404; expect((await webhook()).status).toBe(503);
    expect(messages).toHaveLength(0); expect(sends).toBe(0);
  });
  it("does not override saved revocation with the environment allowlist when permissions cannot be read", async () => {
    failContacts = true; expect((await webhook()).status).toBe(503);
    expect(claimed.size).toBe(0); expect(sends).toBe(0);
    failContacts = false; expect((await webhook()).status).toBe(200);
  });
  it("rejects untrusted requests without touching storage", async () => {
    expect((await webhook("wrong")).status).toBe(401);
    expect(claimed.size).toBe(0); expect(messages).toHaveLength(0);
  });
  it("recovers from an AI failure with one saved incoming copy and one delivered reply", async () => {
    enabled = allowed = true;
    vi.mocked(generateReply).mockRejectedValueOnce(new Error("Temporary provider outage"));
    expect((await webhook()).status).toBe(503); expect(claimed.size).toBe(0); expect(sends).toBe(0);
    expect(await (await webhook()).json()).toMatchObject({ sent: true });
    expect(sends).toBe(1); expect(messages.filter(m => m.direction === "incoming")).toHaveLength(1);
    expect(await (await webhook()).json()).toMatchObject({ duplicate: true }); expect(sends).toBe(1);
  });
  it("keeps ambiguous sends claimed so retries cannot deliver duplicate replies", async () => {
    enabled = allowed = uncertain = true;
    expect(await (await webhook()).json()).toMatchObject({ uncertain: true }); expect(sends).toBe(1);
    uncertain = false;
    expect(await (await webhook()).json()).toMatchObject({ duplicate: true }); expect(sends).toBe(1);
  });
  it("retries a confirmed Telegram rejection without a duplicate-copy failure", async () => {
    enabled = allowed = rejected = true;
    expect((await webhook()).status).toBe(502); expect(claimed.size).toBe(0);
    rejected = false;
    expect(await (await webhook()).json()).toMatchObject({ sent: true });
    expect(messages.filter(m => m.direction === "incoming")).toHaveLength(1);
  });
  it.each(["pause", "revocation", "permission outage"])("rechecks %s after AI generation", async reason => {
    enabled = allowed = true;
    vi.mocked(generateReply).mockImplementationOnce(async () => {
      if (reason === "pause") enabled = false;
      if (reason === "revocation") allowed = false;
      if (reason === "permission outage") failContacts = true;
      return "Hello back";
    });
    expect((await webhook()).status).toBe(reason === "permission outage" ? 503 : 200); expect(sends).toBe(0);
  });
  it.each(["businessConnectionId", "chatId", "senderId", "text"] as const)("does not swallow a duplicate constraint for different %s", async field => {
    const message = { updateId: "123", businessConnectionId: "a", chatId: "42", senderId: "42", senderName: "", username: "", text: "private", direction: "incoming" as const };
    await store.recordMessage(message);
    await expect(store.recordMessage({ ...message, [field]: "different" })).rejects.toThrow();
  });
});
