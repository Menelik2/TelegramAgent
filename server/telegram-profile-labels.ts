import { withOperationDeadline } from "./operation-deadline.js";
import { telegramCall } from "./tenant-agent.js";

type TelegramProfile = { id: number; username?: string; active_usernames?: string[]; first_name?: string; last_name?: string };

function profileLabel(profile: TelegramProfile | undefined, userId: string, fallback: "name" | "id") {
  if (!profile || String(profile.id) !== userId) return null;
  const username = profile.username || profile.active_usernames?.find(Boolean);
  if (username) return "@" + username;
  if (fallback === "id") return userId;
  return [profile.first_name, profile.last_name].filter(Boolean).join(" ").trim() || null;
}

export async function telegramProfileLabels(userIds: string[], { connections, fallback = "name" }: { connections?: ReadonlyMap<string, string>; fallback?: "name" | "id" } = {}) {
  const labels = new Map<string, string>();
  // Keep profile lookups bounded. Missing Telegram data must not prevent loading the list.
  await withOperationDeadline(4000, async () => {
    for (let i = 0; i < userIds.length; i += 5) {
      await Promise.all(userIds.slice(i, i + 5).map(async id => {
        const chat = await telegramCall<TelegramProfile>("getChat", { chat_id: id }).catch(() => undefined);
        let label = profileLabel(chat, id, fallback);
        const connection = connections?.get(id);
        if (!label && connection) {
          const business = await telegramCall<{user: TelegramProfile}>("getBusinessConnection", { business_connection_id: connection }).catch(() => undefined);
          label = profileLabel(business?.user, id, fallback);
        }
        if (label) labels.set(id, label);
      }));
    }
  });
  return labels;
}
