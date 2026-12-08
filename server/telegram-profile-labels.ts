import { withOperationDeadline } from "./operation-deadline.js";
import { telegramCall } from "./tenant-agent.js";

type TelegramProfile = { id: number; username?: string; first_name?: string; last_name?: string };

function profileLabel(profile: TelegramProfile | undefined, userId: string) {
  if (!profile || String(profile.id) !== userId) return null;
  return profile.username ? "@" + profile.username : [profile.first_name, profile.last_name].filter(Boolean).join(" ").trim() || null;
}

export async function telegramProfileLabels(userIds: string[], connections?: ReadonlyMap<string, string>) {
  const labels = new Map<string, string>();
  // Keep profile lookups bounded. Missing Telegram data must not prevent loading the list.
  await withOperationDeadline(4000, async () => {
    for (let i = 0; i < userIds.length; i += 5) {
      await Promise.all(userIds.slice(i, i + 5).map(async id => {
        const chat = await telegramCall<TelegramProfile>("getChat", { chat_id: id }).catch(() => undefined);
        let label = profileLabel(chat, id);
        const connection = connections?.get(id);
        if (!label && connection) {
          const business = await telegramCall<{user: TelegramProfile}>("getBusinessConnection", { business_connection_id: connection }).catch(() => undefined);
          label = profileLabel(business?.user, id);
        }
        if (label) labels.set(id, label);
      }));
    }
  });
  return labels;
}
