import type { Env } from "../../lib/types";
import { requireAdmin } from "../../lib/admin-auth";
import {
  ensureQueue,
  getQueue,
  moveInQueue,
  pinNext,
  reshuffleQueue,
  unpin,
  type QueueRecord
} from "../../lib/queue";
import { jsonResponse } from "../../lib/utils";

function serializeQueueSong(song: QueueRecord) {
  return {
    id: song.id,
    student_id: song.student_id,
    title: song.title,
    recommendation: song.recommendation,
    youtube_id: song.youtube_id,
    queue_order: song.queue_order,
    queue_pinned: Number(song.queue_pinned) === 1,
    queue_locked: Number(song.queue_locked) === 1
  };
}

async function queueResponse(env: Env): Promise<Response> {
  const { current, queue } = await getQueue(env);
  return jsonResponse({
    current: current ? serializeQueueSong(current) : null,
    queue: queue.map(serializeQueueSong)
  });
}

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  try {
    return await queueResponse(env);
  } catch (error) {
    console.error("Failed to load playback queue", error);
    return jsonResponse({ error: "再生順の取得に失敗しました。" }, 500);
  }
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = body.action;

    if (action === "shuffle") {
      await reshuffleQueue(env);
      return await queueResponse(env);
    }

    if (action !== "pin-next" && action !== "unpin" && action !== "move") {
      return jsonResponse({ error: "actionが不正です。" }, 400);
    }

    const requestId = Number(body.request_id);
    if (!Number.isInteger(requestId) || requestId <= 0) {
      return jsonResponse({ error: "request_idが不正です。" }, 400);
    }

    await ensureQueue(env);
    const { current, queue } = await getQueue(env);
    if (current?.id === requestId) {
      return jsonResponse({ error: "再生中の曲は並び替えできません。" }, 400);
    }
    if (!queue.some((song) => song.id === requestId)) {
      return jsonResponse({ error: "対象の曲がキューにありません。" }, 404);
    }

    if (action === "pin-next") {
      await pinNext(env, requestId);
    } else if (action === "unpin") {
      await unpin(env, requestId);
    } else {
      const direction = body.direction;
      if (direction !== "up" && direction !== "down") {
        return jsonResponse({ error: "directionが不正です。" }, 400);
      }
      await moveInQueue(env, requestId, direction);
    }

    return await queueResponse(env);
  } catch (error) {
    console.error("Failed to update playback queue", error);
    return jsonResponse({ error: "再生順の更新に失敗しました。" }, 500);
  }
};
