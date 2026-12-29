// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import TenantUsersPanel from "./TenantUsersPanel";

afterEach(cleanup);

it("opens a shared inbox for reading and returns focus to the account", async () => {
  const apiRequest = vi.fn(async (path: string) => {
    if (path.startsWith("/api/agent/tenant-users")) {
      return Response.json({ users: [
        { ownerId: "41", adminInboxAccess: false },
        { ownerId: "42", ownerLabel:"@shared_owner", adminInboxAccess: true },
      ] });
    }
    if (path === "/api/agent/tenant-inbox/42") {
      return Response.json({ conversations: [
        { chat_id: "77", connection_id: "test", last_at: "2026-12-07T09:00:00Z" },
      ] });
    }
    if (path === "/api/agent/tenant-inbox/42/messages?connection=test&chat=77") {
      return Response.json({ messages: [
        { id: 1, body: "Stored message", direction: "incoming", created_at: "2026-12-07T09:00:00Z" },
      ] });
    }
    throw new Error("Unexpected request");
  });

  render(<TenantUsersPanel apiRequest={apiRequest} />);
  const [privateInbox, sharedInbox] = await screen.findAllByRole<HTMLButtonElement>("button", { name: "View inbox" });
  expect(privateInbox.disabled).toBe(true);
  fireEvent.click(sharedInbox);
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Stored inbox" }));
  expect(screen.getByRole("region", {name:"Stored inbox for @shared_owner"})).toBeTruthy();
  expect(screen.queryByText(/Telegram ID 42/)).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: /Unnamed contact/ }));
  expect(await screen.findByText("Stored message")).toBeTruthy();
  expect(screen.getByRole("heading", {name:"Unnamed contact"})).toBeTruthy();
  expect(screen.queryByText(/Chat 77/)).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to accounts" }));
  expect(screen.queryByText("Stored message")).toBeNull();
  expect(document.activeElement).toBe(sharedInbox);
});

it("opens the designated owner inbox even when the account is absent from the first page", async () => {
  const apiRequest = vi.fn(async (path: string) => {
    if (path.startsWith("/api/agent/tenant-users")) return Response.json({users:[],hasMore:true});
    if (path === "/api/agent/tenant-inbox/457983864") return Response.json({conversations:[{chat_id:"77",connection_id:"c1",last_at:"2026-12-07T09:00:00Z"}]});
    if (path === "/api/agent/tenant-inbox/457983864/messages?connection=c1&chat=77") return Response.json({messages:[{id:1,body:"Owner message",direction:"incoming",created_at:"2026-12-07T09:00:00Z"}]});
    throw new Error("Unexpected request");
  });
  render(<TenantUsersPanel ownerOnly apiRequest={apiRequest} />);
  fireEvent.click(await screen.findByRole("button",{name:/Unnamed contact/}));
  expect(await screen.findByText("Owner message")).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"Refresh"}));
  expect(await screen.findByText("Owner message")).toBeTruthy();
});

it("sends replies and changes AI only in the owner inbox", async () => {
  const apiRequest = vi.fn(async (path:string, init?:RequestInit) => {
    if (path === "/api/agent/tenant-inbox/457983864") return Response.json({conversations:[{chat_id:"77",connection_id:"c1",last_at:"2026-12-07",ai_allowed:true}]});
    if (path.includes("/messages?")) return Response.json({messages:[]});
    if (path.endsWith("/reply")) return Response.json({ok:true,sent:true,stored:true});
    if (path.endsWith("/ai")) return Response.json({ok:true,connection:"c1",chat:"77",allowed:JSON.parse(String(init?.body)).allowed});
    throw new Error("Unexpected request");
  });
  render(<TenantUsersPanel ownerOnly apiRequest={apiRequest}/>);
  fireEvent.click(await screen.findByRole("button",{name:/Unnamed contact/}));
  const input = await screen.findByLabelText("Manual reply");
  fireEvent.change(input,{target:{value:"Hello"}});
  fireEvent.click(screen.getByRole("button",{name:"Send reply"}));
  await screen.findByText("Reply sent.");
  expect((input as HTMLTextAreaElement).value).toBe("");
  fireEvent.click(screen.getByRole("button",{name:"Pause AI"}));
  await screen.findByRole("button",{name:"Allow AI"});
  expect(apiRequest).toHaveBeenCalledWith("/api/agent/tenant-inbox/457983864/ai", expect.objectContaining({method:"PUT"}));
});

it("preserves an owner reply and warns when the delivery response is lost", async () => {
  const apiRequest = vi.fn(async (path:string) => {
    if (path === "/api/agent/tenant-inbox/457983864") return Response.json({conversations:[{chat_id:"77",connection_id:"c1",last_at:"2026-12-07",ai_allowed:true}]});
    if (path.includes("/messages?")) return Response.json({messages:[]});
    if (path.endsWith("/reply")) throw new TypeError("Network unavailable");
    throw new Error("Unexpected request");
  });
  render(<TenantUsersPanel ownerOnly apiRequest={apiRequest}/>);
  fireEvent.click(await screen.findByRole("button",{name:/Unnamed contact/}));
  const input = await screen.findByLabelText("Manual reply") as HTMLTextAreaElement;
  fireEvent.change(input,{target:{value:"Pending message"}});
  fireEvent.click(screen.getByRole("button",{name:"Send reply"}));
  await screen.findByText(/Check Telegram before retrying/);
  expect(input.value).toBe("Pending message");
});
