// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";

let history:Record<string,Array<{id:number;direction:string;text:string}>>;
let conversations:Array<Record<string,string>>;
let replies:Array<{id:string;text:string}>;
const json=(data:unknown)=>new Response(JSON.stringify(data),{headers:{"content-type":"application/json"}});
beforeEach(()=>{
  window.sessionStorage.setItem("dashboardApiToken","test-token");
  history={"direct~42":[{id:1,direction:"incoming",text:"Hello Alex"}],"direct~43":[{id:2,direction:"incoming",text:"Hello Blair"}]};
  conversations=[{conversationId:"direct~42",chatId:"42",senderId:"42",senderName:"Alex"},{conversationId:"direct~43",chatId:"43",senderId:"43",senderName:"Blair"}];replies=[];
  vi.stubGlobal("fetch",vi.fn(async(input:string,init:RequestInit={})=>{
    const url=new URL(input,"http://test");
    if(url.pathname==="/api/status")return json({ok:true,telegramConfigured:true,automationEnabled:false});
    if(url.pathname==="/api/inbox")return json({conversations});
    if(url.pathname==="/api/inbox/history"){history={"direct~42":[],"direct~43":[]};conversations=[];return json({ok:true,deletedCount:2});}
    const match=url.pathname.match(/^\/api\/inbox\/(.+)\/(messages|reply)$/);
    if(match){const id=decodeURIComponent(match[1]);if(match[2]==="messages")return json({messages:history[id],hasMore:false,nextOffset:history[id].length});
      const {text}=JSON.parse(String(init.body));replies.push({id,text});history[id].push({id:3,direction:"outgoing",text});return json({ok:true,sent:true});}
    if(url.pathname==="/api/agent/contacts")return json({contacts:[{senderId:"42",enabled:true},{senderId:"43",enabled:false}]});
    if(url.pathname==="/api/activity")return json({events:[]});
    return json({ok:true,ownerIds:[]});
  }));
});
afterEach(()=>{cleanup();window.sessionStorage.clear();vi.unstubAllGlobals();vi.restoreAllMocks();});
async function openInbox(){render(<App/>);fireEvent.click(screen.getByRole("button",{name:"Inbox"}));await screen.findByText("Hello Alex");}
describe("Workspace / Inbox controls",()=>{
  it("opens a shared account's read-only messages directly from Inbox in multi-user mode", async () => {
    let sharedText = "Shared message";
    const workspaceFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://test");
      if (url.pathname === "/api/status") return json({ok:true, multiUser:true, automationEnabled:false});
      if (url.pathname === "/api/agent/tenant-users" && url.searchParams.get("shared") === "1")
        return json({ users:[{ ownerId:"123", ownerLabel:"@business_owner", adminInboxAccess:true, connections:1, readyConnections:1 }] });
      if (url.pathname === "/api/agent/tenant-inbox/457983864") return json({conversations:[{connection_id:"owner",chat_id:"999",contact_label:"@owner_contact",last_at:"2026-12-01"}]});
      if (url.pathname === "/api/agent/tenant-inbox/123") return json({conversations:[{connection_id:"c1",chat_id:"456",contact_label:"@contact_name",last_at:"2026-12-01"}]});
      if (url.pathname === "/api/agent/tenant-inbox/123/messages") return json({messages:[{id:1,body:sharedText,direction:"incoming",created_at:"2026-12-01"}]});
      return workspaceFetch(input, init);
    });
    render(<App/>);
    fireEvent.click(screen.getByRole("button", {name:"Inbox"}));
    await screen.findByRole("button", {name:/@owner_contact/});
    fireEvent.click(screen.getByRole("button", {name:"Shared inboxes"}));
    fireEvent.click(await screen.findByRole("button", {name:"View inbox"}));
    fireEvent.click(await screen.findByRole("button", {name:/@contact_name/}));
    await screen.findByText("Shared message");
    expect(screen.getByRole("heading", {name:"@contact_name"})).toBeTruthy();
    expect(screen.getByRole("region", {name:"Stored inbox for @business_owner"})).toBeTruthy();
    expect(screen.queryByRole("textbox", {name:"Reply message"})).toBeNull();
    sharedText = "Updated shared message";
    fireEvent.click(screen.getByRole("button", {name:"Refresh connected users"}));
    await screen.findByText("Updated shared message");
    fireEvent.click(screen.getByRole("button", {name:"Owner inbox"}));
    await screen.findByRole("button", {name:/@owner_contact/});
    expect(screen.queryByText("Shared message")).toBeNull();
  });
  it("navigates, refreshes the open conversation and sends a reply without blanking the thread",async()=>{
    await openInbox();fireEvent.click(screen.getByRole("button",{name:"Refresh"}));
    await waitFor(()=>expect(screen.queryByText("Loading conversation…")).toBeNull());expect(screen.getByText("Hello Alex")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox",{name:"Reply message"}),{target:{value:"My manual reply"}});
    fireEvent.click(screen.getByRole("button",{name:"Send"}));
    await screen.findByText("My manual reply");expect(replies).toEqual([{id:"direct~42",text:"My manual reply"}]);
  });
  it("shows the contact username and lets the operator recover from an empty search", async () => {
    conversations[0].username = "alex_contact";
    await openInbox();
    expect(screen.getByRole("button", { name: /@alex_contact/ })).toBeTruthy();
    const search = screen.getByRole("textbox", { name: "Search" });
    fireEvent.change(search, { target: { value: "Alex" } });
    expect(document.querySelectorAll(".conversation")).toHaveLength(1);
    fireEvent.change(search, { target: { value: "missing" } });
    expect(screen.getByText("No matching conversations")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(document.querySelectorAll(".conversation")).toHaveLength(2);
  });
  it("preserves each draft when navigating between conversations and returning to the mobile list",async()=>{
    await openInbox();fireEvent.change(screen.getByRole("textbox",{name:"Reply message"}),{target:{value:"For Alex"}});
    fireEvent.click(screen.getByRole("button",{name:/Blair/}));await screen.findByText("Hello Blair");
    expect((screen.getByRole("textbox",{name:"Reply message"}) as HTMLTextAreaElement).value).toBe("");
    fireEvent.click(screen.getByRole("button",{name:"Back to conversations"}));
    expect(document.querySelector(".inbox-list")?.classList.contains("mobile-hidden")).toBe(false);
    fireEvent.click(screen.getByRole("button",{name:/Alex.*AI enabled/}));
    expect((screen.getByRole("textbox",{name:"Reply message"}) as HTMLTextAreaElement).value).toBe("For Alex");
  });
  it("clears the inbox after the updated confirmation phrase",async()=>{
    await openInbox();
    fireEvent.click(screen.getByRole("button",{name:/Blair/}));
    await screen.findByText("Hello Blair");
    fireEvent.click(screen.getByRole("button",{name:"Clear inbox"}));
    const confirm = screen.getByRole<HTMLButtonElement>("button",{name:"Confirm cleanup"});
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Type CLEAR INBOX to confirm"), {target:{value:"clear inbox "}});
    fireEvent.click(confirm);
    await screen.findByText("Cleared 2 stored workspace message copies.");
    const deletions = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/api/inbox/history"));
    expect(deletions).toHaveLength(1);
    expect(deletions[0][1]).toMatchObject({method:"DELETE",headers:{"x-confirm-inbox-cleanup":"DELETE_STORED_COPIES_ONLY"}});
    await screen.findByText("No conversations");
    expect(document.querySelectorAll(".conversation")).toHaveLength(0);
    expect(document.querySelector(".inbox-list")?.classList.contains("mobile-hidden")).toBe(false);
  });
  it("cancels in the dashboard without issuing a cleanup request or keeping the phrase", async () => {
    await openInbox();
    fireEvent.click(screen.getByRole("button", {name:"Clear inbox"}));
    fireEvent.change(screen.getByLabelText("Type CLEAR INBOX to confirm"), {target:{value:"CLEAR INBOX"}});
    fireEvent.click(screen.getByRole("button", {name:"Cancel"}));
    expect(screen.queryByRole("button", {name:"Confirm cleanup"})).toBeNull();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/api/inbox/history"))).toBe(false);
    fireEvent.click(screen.getByRole("button", {name:"Clear inbox"}));
    expect(screen.getByRole<HTMLButtonElement>("button", {name:"Confirm cleanup"}).disabled).toBe(true);
  });
  it("does not send on IME composition or Shift+Enter",async()=>{
    await openInbox();const input=screen.getByRole("textbox",{name:"Reply message"});
    fireEvent.change(input,{target:{value:"ሰላም"}});fireEvent.keyDown(input,{key:"Enter",isComposing:true});fireEvent.keyDown(input,{key:"Enter",shiftKey:true});
    expect(replies).toEqual([]);
  });
});
