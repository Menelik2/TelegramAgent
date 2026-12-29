// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";

afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); });

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const click = (name: string) => fireEvent.click(button(name));

it("verifies the entered token before loading private data and clears private panels on disconnect", async () => {
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    const token = new Headers(init?.headers).get("x-dashboard-token");
    if (url === "/api/agent/session") return token === "valid"
      ? Response.json({ authenticated: true })
      : Response.json({ error: "Invalid token" }, { status: 401 });
    if (url === "/api/agent/owner-ids") return Response.json({ownerIds:["123"],owners:[{id:"123",name:"Owner name"}]});
    return Response.json({ automationEnabled: false });
  });
  vi.stubGlobal("fetch", request);
  render(<App />);
  click("Settings");
  const settings = within(screen.getByRole("main"));
  const tokenInput = settings.getByLabelText("Dashboard API token");
  fireEvent.change(tokenInput, { target: { value: "wrong" } });
  fireEvent.click(settings.getByRole("button", { name: "Verify & refresh status" }));
  await screen.findByText("Invalid token");
  expect(sessionStorage.getItem("dashboardApiToken")).toBeNull();
  expect(request.mock.calls.some(([url]) => url === "/api/agent/owner-ids")).toBe(false);
  fireEvent.change(tokenInput, { target: { value: " valid " } });
  fireEvent.click(settings.getByRole("button", { name: "Verify & refresh status" }));
  await screen.findByText("Owner name");
  expect(sessionStorage.getItem("dashboardApiToken")).toBe("valid");
  fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: "Disconnect" }));
  expect(screen.queryByText("Owner name")).toBeNull();
  expect(sessionStorage.getItem("dashboardApiToken")).toBeNull();
});

it("keeps settings writes disabled when their reads fail", async () => {
  sessionStorage.setItem("dashboardApiToken","valid");
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/ai-settings") || url.endsWith("/owner-ids")
    ? Response.json({error: "Database unavailable"}, {status: 503})
    : Response.json({ automationEnabled: null })));
  render(<App />);
  expect(await screen.findByText("Unknown")).toBeTruthy();
  expect(button("Start").disabled).toBe(true);
  click("Settings");
  await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
  expect(button("Save AI settings").disabled).toBe(true);
  expect(button("Test model").disabled).toBe(true);
  expect(button("Save owner IDs").disabled).toBe(true);
});

it("runs start, pause and emergency stop against the saved automation state", async () => {
  sessionStorage.setItem("dashboardApiToken","valid");
  let enabled = false;
  const actions: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      actions.push(url);
      enabled = url.endsWith("/resume");
    }
    return Response.json({ automationEnabled: enabled });
  }));
  render(<App />);
  click("Automation");
  const run = async (name: string) => {
    await waitFor(() => expect(button(name).disabled).toBe(false));
    click(name);
  };
  await run("Start automation");
  await run("Pause automation");
  await run("Start automation");
  await run("Emergency stop");
  await waitFor(() => expect(button("Start automation").disabled).toBe(false));
  expect(actions).toEqual(["/api/agent/resume","/api/agent/pause","/api/agent/resume","/api/agent/emergency-stop"]);
});

it("saves and deletes a memory, changes a contact permission, and previews saved personality settings", async () => {
  sessionStorage.setItem("dashboardApiToken","valid");
  let memory = "", memoryEnabled = true, allowed = false, tone = "";
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith("/memories/1") && init?.method === "DELETE") memory = "";
    if (url.endsWith("/memories/1") && init?.method === "PATCH") {
      if (body.memory !== undefined) memory = body.memory;
      if (body.enabled !== undefined) memoryEnabled = body.enabled;
      return Response.json({changes:body});
    }
    if (url.endsWith("/memories")) {
      if (init?.method === "POST") memory = body.memory;
      return Response.json({ memories: memory ? [{id:1, category:"fact", memory, enabled:memoryEnabled}] : [] });
    }
    if (url.endsWith("/contacts/42")) allowed = body.enabled;
    if (url.endsWith("/contacts?labels=1")) return Response.json({contacts:[{senderId:"42", label:"@office_contact", enabled:allowed}, {senderId:"43", label:null, enabled:true}]});
    if (url.endsWith("/preferences")) {
      if (init?.method === "PUT") tone = body.tone;
      return Response.json({preferences:{tone}});
    }
    if (url.endsWith("/simulate")) return Response.json({reply:"Preview reply"});
    return Response.json({automationEnabled:false});
  }));
  render(<App />);
  click("Memory");
  fireEvent.change(screen.getByPlaceholderText("Short fact the agent should remember"), {target:{value:"Office opens at nine"}});
  await waitFor(() => expect(button("Save memory").disabled).toBe(false));
  click("Save memory");
  await screen.findByText("Office opens at nine");
  click("Pause");
  await screen.findByRole("button", {name:"Resume"});
  expect(memoryEnabled).toBe(false);
  click("Edit");
  fireEvent.change(screen.getByRole("textbox", {name:"Edit memory"}), {target:{value:"Office opens at ten"}});
  click("Save changes");
  await screen.findByText("Office opens at ten");
  click("Resume");
  await screen.findByRole("button", {name:"Pause"});
  expect(memoryEnabled).toBe(true);
  click("Delete");
  await waitFor(() => expect(screen.queryByText("Office opens at ten")).toBeNull());
  click("Contacts");
  await screen.findByText("@office_contact");
  expect(screen.getByText("43")).toBeTruthy();
  expect(screen.queryByText("42")).toBeNull();
  fireEvent.click(await screen.findByRole("button", {name:"Allow"}));
  await waitFor(() => expect(screen.queryByRole("button", {name:"Allow"})).toBeNull());
  expect(allowed).toBe(true);
  click("AI personality");
  await waitFor(() => expect(button("Save personality").disabled).toBe(false));
  click("Save personality");
  await waitFor(() => expect(tone).toBeTruthy());
  fireEvent.change(screen.getByPlaceholderText("Sample message from a contact"), {target:{value:"When do you open?"}});
  click("Generate test reply");
  expect(await screen.findByText("Preview reply")).toBeTruthy();
});

it("shows pending and failed Overview checks and recovers on refresh", async () => {
  let resolveStatus!: (response: Response) => void;
  let current: () => Promise<Response> = () => new Promise(resolve => { resolveStatus = resolve; });
  vi.stubGlobal("fetch", vi.fn(() => current()));
  render(<App />);
  expect(screen.getByText("Checking Telegram…")).toBeTruthy();
  expect(screen.queryByText("Not configured")).toBeNull();

  const ready = () => Response.json({ automationEnabled: false, telegramConfigured: true,
    storageConfigured: true, aiConfigured: true, aiProvider: "test-model", lastActivityAt: "2026-12-01T10:00:00Z" });
  resolveStatus(ready());
  await screen.findByText("test-model");
  expect(document.querySelector('time[datetime="2026-12-01T10:00:00.000Z"]')).toBeTruthy();
  current = async () => Response.json({error:"Status service offline"}, {status:503});
  click("Refresh status");
  await screen.findByRole("alert");
  expect(screen.queryByText("test-model")).toBeNull();
  expect(screen.getByText("Telegram status unavailable")).toBeTruthy();
  expect(screen.getByText(/Last successful check/)).toBeTruthy();

  current = async () => ready();
  click("Refresh status");
  await screen.findByText("test-model");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(button("Open workspace inbox").disabled).toBe(true);
});

it("opens the workspace inbox from a multi-user Overview", async () => {
  sessionStorage.setItem("dashboardApiToken", "valid");
  const request = vi.fn(async (url: string) => {
    if (url === "/api/status") return Response.json({multiUser:true, automationEnabled:true, telegramConfigured:true});
    if (url === "/api/inbox") return Response.json({conversations:[], multiUser:true});
    return Response.json({contacts:[], ownerIds:[]});
  });
  vi.stubGlobal("fetch", request);
  render(<App />);
  await screen.findByText("Personal drafts");
  expect(screen.queryByRole("button", {name:"Pause"})).toBeNull();
  expect(screen.getByRole("button", {name:"View connected users"})).toBeTruthy();
  click("Open owner inbox");
  await screen.findByRole("heading", {name:"Stored inbox"});
  expect(request.mock.calls.some(([url]) => url === "/api/agent/tenant-inbox/457983864")).toBe(true);
});

it("explains fallback availability and saves the selected setting", async () => {
  sessionStorage.setItem("dashboardApiToken","valid");
  let saved: Record<string,unknown> | undefined;
  vi.stubGlobal("fetch",vi.fn(async (url:string, init?:RequestInit) => {
    if (url === "/api/agent/ai-settings" && init?.method === "PUT") {
      saved = JSON.parse(String(init.body));
      return Response.json({ok:true,settings:saved});
    }
    if (url === "/api/agent/ai-settings") return Response.json({
      settings:{provider:"gemini",model:"gemini-3.5-flash-lite",fallbackEnabled:false},
      providers:[{id:"gemini",label:"Google Gemini",configured:true,models:["gemini-3.5-flash-lite"]},{id:"openai",label:"OpenAI",configured:true,models:["gpt-4o-mini","gpt-4o"]}]
    });
    return Response.json({automationEnabled:false});
  }));
  render(<App />);
  click("Settings");
  const fallback = await screen.findByRole<HTMLInputElement>("checkbox",{name:/Automatic provider fallback/});
  await waitFor(() => expect(fallback.disabled).toBe(false));
  fireEvent.click(fallback);
  click("Save AI settings");
  await screen.findByText("AI provider settings saved.");
  expect(saved).toMatchObject({provider:"gemini",fallbackEnabled:true});
  fireEvent.click(fallback);
  expect(screen.queryByText("AI provider settings saved.")).toBeNull();
  click("Test model");
  await screen.findByText("Model test could not be confirmed.");
});
