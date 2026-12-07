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
        { ownerId: "42", adminInboxAccess: true },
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
  fireEvent.click(await screen.findByRole("button", { name: /Chat 77/ }));
  expect(await screen.findByText("Stored message")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to accounts" }));
  expect(screen.queryByText("Stored message")).toBeNull();
  expect(document.activeElement).toBe(sharedInbox);
});
