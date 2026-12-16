import type { Env, RequestRecord } from "./types";

// Playback queue: the order in which unplayed requests will be broadcast is
// decided ahead of time instead of being drawn at random when a track ends.
//
// - Every unplayed request has a queue_order slot. The queue is the unplayed
//   requests sorted by queue_pinned DESC, queue_order ASC, id ASC. The track
//   currently playing is excluded from selection and shown separately.
// - Whenever a new request is posted, the free (not pinned, not locked)
//   slots are reshuffled with fairness weights, so the order stays random
//   but biased toward students who have been played less.
// - Pinned requests are "interrupt reservations" (like karaoke): they form
//   a FIFO block at the head of the queue and never move during a reshuffle.
// - Locked requests were moved by hand; a reshuffle keeps their slot.
// - Songs by students who already had a song played today are demoted
//   behind the other free songs whenever the queue is shuffled, and right
//   after a track finishes, so the same student does not play twice in a
//   day while other students are still waiting. This is a soft preference:
//   pinned/locked songs always keep their place, and if only demoted songs
//   remain they simply play in queue order instead of stopping playback.

export interface QueueRecord extends RequestRecord {
  queue_order: number | null;
  queue_pinned: number;
  queue_locked: number;
}

const QUEUE_ORDER_BY = "queue_pinned DESC, queue_order ASC, id ASC";

function calcWeight(
  song: RequestRecord,
  totals: Map<string, number>,
  todayMap: Map<string, number>,
  recentMap: Map<string, number>
): number {
  const posted = totals.get(song.student_id) ?? 1;
  const todayPlayed = todayMap.get(song.student_id) ?? 0;
  const recentPenalty = recentMap.get(song.student_id) ?? 0;

  const base = 1 / posted;
  const todayFactor = 1 / (1 + todayPlayed * 1.2);
  const recentFactor = Math.max(0.15, 1 - recentPenalty * 0.35);
  const replayFactor = song.play_count > 0 ? 1 / (1 + song.play_count * 0.5) : 1;

  return Math.max(0.001, base * todayFactor * recentFactor * replayFactor);
}

async function loadWeightMaps(env: Env) {
  const [totalByStudentResult, todayByStudentResult, recentResult] = await Promise.all([
    env.DB.prepare("SELECT student_id, COUNT(*) AS c FROM requests GROUP BY student_id").all<{ student_id: string; c: number }>(),
    env.DB.prepare(
      `SELECT r.student_id, COUNT(ph.id) AS c
       FROM play_history ph
       JOIN requests r ON r.id = ph.request_id
       WHERE date(datetime(ph.played_at, '+9 hours')) = date(datetime('now', '+9 hours'))
       GROUP BY r.student_id`
    ).all<{ student_id: string; c: number }>(),
    env.DB.prepare(
      `SELECT r.student_id
       FROM play_history ph
       JOIN requests r ON r.id = ph.request_id
       ORDER BY ph.played_at DESC
       LIMIT 5`
    ).all<{ student_id: string }>()
  ]);

  const totals = new Map(totalByStudentResult.results.map((x) => [x.student_id, Number(x.c)]));
  const todayMap = new Map(todayByStudentResult.results.map((x) => [x.student_id, Number(x.c)]));
  const recentMap = new Map<string, number>();
  for (const row of recentResult.results) {
    recentMap.set(row.student_id, (recentMap.get(row.student_id) ?? 0) + 1);
  }

  return { totals, todayMap, recentMap };
}

// Weighted random permutation (Efraimidis-Spirakis): each item gets the key
// u^(1/w); sorting by key descending yields a permutation where heavier
// items tend to come first, with probability proportional to their weight.
async function weightedShuffle(env: Env, songs: QueueRecord[]): Promise<QueueRecord[]> {
  if (songs.length <= 1) return [...songs];
  const { totals, todayMap, recentMap } = await loadWeightMaps(env);
  return songs
    .map((song) => ({
      song,
      key: Math.pow(Math.random(), 1 / calcWeight(song, totals, todayMap, recentMap))
    }))
    .sort((a, b) => b.key - a.key)
    .map((entry) => entry.song);
}

// Students who already had a song played today (JST). last_played_at is
// stamped when a song is selected, so the student currently playing counts
// too; play_history covers songs that finished earlier today.
export async function getPlayedTodayStudentIds(env: Env): Promise<Set<string>> {
  const result = await env.DB.prepare(
    `SELECT DISTINCT student_id
     FROM requests
     WHERE last_played_at IS NOT NULL
       AND date(datetime(last_played_at, '+9 hours')) = date(datetime('now', '+9 hours'))

     UNION

     SELECT DISTINCT r.student_id
     FROM play_history ph
     JOIN requests r ON r.id = ph.request_id
     WHERE date(datetime(ph.played_at, '+9 hours')) = date(datetime('now', '+9 hours'))`
  ).all<{ student_id: string }>();
  return new Set((result.results ?? []).map((row) => row.student_id));
}

// Split songs into those by students not yet played today ("fresh") and
// those by students already played today ("demoted"), preserving the
// relative order inside each group.
function partitionByPlayedToday(
  songs: QueueRecord[],
  playedTodayIds: Set<string>
): { fresh: QueueRecord[]; demoted: QueueRecord[] } {
  const fresh: QueueRecord[] = [];
  const demoted: QueueRecord[] = [];
  for (const song of songs) {
    if (playedTodayIds.has(song.student_id)) {
      demoted.push(song);
    } else {
      fresh.push(song);
    }
  }
  return { fresh, demoted };
}

// Fairness-weighted shuffle that also keeps demoted songs (students already
// played today) behind all fresh songs.
async function weightedShuffleWithDemotion(env: Env, songs: QueueRecord[]): Promise<QueueRecord[]> {
  const playedTodayIds = await getPlayedTodayStudentIds(env);
  const { fresh, demoted } = partitionByPlayedToday(songs, playedTodayIds);
  const [shuffledFresh, shuffledDemoted] = await Promise.all([
    weightedShuffle(env, fresh),
    weightedShuffle(env, demoted)
  ]);
  return [...shuffledFresh, ...shuffledDemoted];
}

export async function ensureQueue(env: Env): Promise<void> {
  // Databases created before the queue existed lack these columns. Adding
  // them here keeps existing databases working even before migration 0005
  // runs, the same way ensurePlaybackState handles its columns.
  for (const column of [
    "queue_order REAL",
    "queue_pinned INTEGER NOT NULL DEFAULT 0",
    "queue_locked INTEGER NOT NULL DEFAULT 0"
  ]) {
    try {
      await env.DB.prepare(`ALTER TABLE requests ADD COLUMN ${column}`).run();
    } catch {
      // Column already exists.
    }
  }

  const result = await env.DB.prepare(
    `SELECT * FROM requests WHERE played = 0 ORDER BY id ASC`
  ).all<QueueRecord>();
  const unplayed = result.results ?? [];
  const unordered = unplayed.filter((song) => song.queue_order === null || song.queue_order === undefined);
  if (unordered.length === 0) return;

  if (unordered.length === unplayed.length) {
    // First run after the queue was introduced: give the whole backlog a
    // fairness-weighted random order, with students already played today
    // demoted behind the rest.
    const shuffled = await weightedShuffleWithDemotion(env, unplayed);
    await env.DB.batch(
      shuffled.map((song, index) =>
        env.DB.prepare(`UPDATE requests SET queue_order = ?1 WHERE id = ?2`).bind(index + 1, song.id)
      )
    );
    return;
  }

  // Songs without a slot yet (e.g. posted while the reshuffle hook failed)
  // go to the end; the next reshuffle mixes the free ones back in.
  const maxOrder = Math.max(...unplayed.map((song) => Number(song.queue_order ?? 0)));
  await env.DB.batch(
    unordered.map((song, index) =>
      env.DB.prepare(`UPDATE requests SET queue_order = ?1 WHERE id = ?2`).bind(maxOrder + 1 + index, song.id)
    )
  );
}

async function getCurrentRequestId(env: Env): Promise<number | null> {
  const row = await env.DB.prepare(
    `SELECT request_id FROM playback_state WHERE id = 1 AND status IN ('playing', 'paused')`
  ).first<{ request_id: number | null }>().catch(() => null);
  return row?.request_id ?? null;
}

export async function getQueue(env: Env): Promise<{ current: QueueRecord | null; queue: QueueRecord[] }> {
  await ensureQueue(env);
  const currentId = await getCurrentRequestId(env);

  const result = await env.DB.prepare(
    `SELECT * FROM requests WHERE played = 0 ORDER BY ${QUEUE_ORDER_BY}`
  ).all<QueueRecord>();
  const unplayed = result.results ?? [];

  const current = currentId !== null ? unplayed.find((song) => song.id === currentId) ?? null : null;
  const queue = unplayed.filter((song) => song.id !== currentId);
  return { current, queue };
}

// The free pool: unplayed songs that a reshuffle may move, in queue order.
// Pinned and locked songs keep their exact slot, and the currently playing
// track is left alone.
async function loadFreePool(env: Env): Promise<QueueRecord[]> {
  const currentId = await getCurrentRequestId(env);
  const result = await env.DB.prepare(
    `SELECT * FROM requests WHERE played = 0 ORDER BY ${QUEUE_ORDER_BY}`
  ).all<QueueRecord>();
  return (result.results ?? []).filter(
    (song) => song.id !== currentId && Number(song.queue_pinned) === 0 && Number(song.queue_locked) === 0
  );
}

// Deal songs into the free pool's existing slots, in the given order.
async function assignFreeSlots(env: Env, free: QueueRecord[], ordered: QueueRecord[]): Promise<void> {
  const slots = free.map((song) => Number(song.queue_order)).sort((a, b) => a - b);
  const updates = ordered
    .map((song, index) => ({ song, slot: slots[index] }))
    .filter(({ song, slot }) => Number(song.queue_order) !== slot)
    .map(({ song, slot }) =>
      env.DB.prepare(`UPDATE requests SET queue_order = ?1 WHERE id = ?2`).bind(slot, song.id)
    );
  if (updates.length > 0) {
    await env.DB.batch(updates);
  }
}

// Reshuffle the free slots: pinned and locked songs keep their exact slot,
// the remaining songs are dealt into the remaining slots in fairness-
// weighted random order, with students already played today demoted behind
// the rest. The currently playing track is left alone.
export async function reshuffleQueue(env: Env): Promise<void> {
  await ensureQueue(env);
  const free = await loadFreePool(env);
  if (free.length <= 1) return;

  const shuffled = await weightedShuffleWithDemotion(env, free);
  await assignFreeSlots(env, free, shuffled);
}

// Move free songs by students already played today behind all other free
// songs, keeping the relative order inside each group. Called right before
// selecting the next track so a student whose song just finished does not
// immediately play again while other students are still waiting. Pinned and
// locked songs are untouched, so an admin reservation still wins.
export async function demotePlayedToday(env: Env): Promise<void> {
  await ensureQueue(env);
  const free = await loadFreePool(env);
  if (free.length <= 1) return;

  const playedTodayIds = await getPlayedTodayStudentIds(env);
  if (playedTodayIds.size === 0) return;

  const { fresh, demoted } = partitionByPlayedToday(free, playedTodayIds);
  if (fresh.length === 0 || demoted.length === 0) return;

  await assignFreeSlots(env, free, [...fresh, ...demoted]);
}

// Interrupt reservation: the song joins the pinned block at the head of the
// queue. Multiple reservations play in the order they were made (FIFO).
export async function pinNext(env: Env, requestId: number): Promise<void> {
  await ensureQueue(env);
  const row = await env.DB.prepare(
    `SELECT MAX(queue_order) AS max_order FROM requests WHERE played = 0 AND queue_pinned = 1`
  ).first<{ max_order: number | null }>();
  const nextOrder = (row?.max_order ?? 0) + 1;

  await env.DB.prepare(
    `UPDATE requests
     SET queue_pinned = 1, queue_locked = 1, queue_order = ?1
     WHERE id = ?2 AND played = 0`
  ).bind(nextOrder, requestId).run();
}

export async function unpin(env: Env, requestId: number): Promise<void> {
  await ensureQueue(env);
  await env.DB.prepare(
    `UPDATE requests
     SET queue_pinned = 0, queue_locked = 0
     WHERE id = ?1 AND played = 0`
  ).bind(requestId).run();
  // Back into the random pool right away.
  await reshuffleQueue(env);
}

// Swap the song with its neighbour in display order and lock it there, so a
// later reshuffle does not undo the manual adjustment.
export async function moveInQueue(env: Env, requestId: number, direction: "up" | "down"): Promise<void> {
  const { queue } = await getQueue(env);
  const index = queue.findIndex((song) => song.id === requestId);
  if (index === -1) return;

  const neighbourIndex = direction === "up" ? index - 1 : index + 1;
  if (neighbourIndex < 0 || neighbourIndex >= queue.length) return;

  const song = queue[index];
  const neighbour = queue[neighbourIndex];

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE requests SET queue_pinned = ?1, queue_order = ?2, queue_locked = 1 WHERE id = ?3`
    ).bind(Number(neighbour.queue_pinned), neighbour.queue_order, song.id),
    env.DB.prepare(
      `UPDATE requests SET queue_pinned = ?1, queue_order = ?2 WHERE id = ?3`
    ).bind(Number(song.queue_pinned), song.queue_order, neighbour.id)
  ]);
}

// The next track is simply the head of the queue. Fairness is handled by
// the shuffle weights and by demotePlayedToday running before selection,
// not by excluding anyone here: if only demoted songs remain, the head of
// the queue still plays instead of stopping playback.
export async function selectNextFromQueue(
  env: Env,
  excludeRequestId: number | null
): Promise<{ song: QueueRecord | null; error?: string }> {
  await ensureQueue(env);

  const statement = env.DB.prepare(
    `SELECT * FROM requests
     WHERE played = 0 AND (?1 IS NULL OR id != ?1)
     ORDER BY ${QUEUE_ORDER_BY}
     LIMIT 1`
  );
  const song = await statement.bind(excludeRequestId).first<QueueRecord>();

  if (!song) {
    return { song: null, error: "未再生の曲がありません。すべてのリクエストが消化されました。" };
  }

  await env.DB.prepare(
    `UPDATE requests SET last_played_at = datetime('now') WHERE id = ?1`
  ).bind(song.id).run();

  return { song };
}
