import type { Env } from "../lib/types";
import { jsonResponse } from "../lib/utils";
import { ensureQueue, reshuffleQueue } from "../lib/queue";

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const key = request.headers.get("x-admin-key");
  if (!env.ADMIN_KEY || key !== env.ADMIN_KEY) return jsonResponse({ error: "forbidden" }, 403);

  await ensureQueue(env);
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE requests SET played = 0, played_today = 0, last_played_at = NULL, queue_pinned = 0, queue_locked = 0"
    ),
    env.DB.prepare("DELETE FROM play_history")
  ]);
  // Everything is unplayed again: deal a fresh weighted-random order.
  await reshuffleQueue(env);

  return jsonResponse({ ok: true, message: "リセット完了" });
};
