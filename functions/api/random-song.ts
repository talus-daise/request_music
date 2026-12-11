import type { Env } from "../lib/types";
import { getPlaybackState, MAX_PLAY_SECONDS } from "../lib/playback";
import { selectNextFromQueue } from "../lib/queue";
import { jsonResponse } from "../lib/utils";

// Legacy endpoint (no frontend calls it anymore). Selection is no longer a
// draw at this point: it returns the head of the pre-decided playback
// queue, excluding the track that is currently playing.
export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const state = await getPlaybackState(env);
  const currentId = state.status === "playing" || state.status === "paused" ? state.request_id : null;
  const { song, error } = await selectNextFromQueue(env, currentId);

  if (!song) {
    return jsonResponse({ error }, 404);
  }

  return jsonResponse({
    id: song.id,
    student_id: song.student_id,
    title: song.title,
    recommendation: song.recommendation,
    youtube_id: song.youtube_id,
    max_duration_sec: MAX_PLAY_SECONDS
  });
};
