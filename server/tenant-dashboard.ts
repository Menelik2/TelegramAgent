import { webhookOrigin } from "./webhook-setup.js";

/** Use the same trusted, public HTTPS origin as Telegram webhook registration. */
export function tenantDashboardUrl(): string | null {
  const origin = webhookOrigin();
  return origin ? new URL("/dashboard", origin).href : null;
}
