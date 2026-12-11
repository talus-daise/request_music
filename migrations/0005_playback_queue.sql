-- Pre-decided playback queue. queue_order is the song's slot among the
-- unplayed requests; queue_pinned marks an interrupt reservation (FIFO
-- block at the head of the queue) and queue_locked marks a song whose
-- position was adjusted by hand. Pinned/locked songs keep their slot when
-- the free slots are reshuffled on each new request. The API also adds
-- these columns automatically (ensureQueue), so this migration is optional.
ALTER TABLE requests ADD COLUMN queue_order REAL;
ALTER TABLE requests ADD COLUMN queue_pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE requests ADD COLUMN queue_locked INTEGER NOT NULL DEFAULT 0;

-- Failed admin login attempts, for rate limiting /api/admin/login. The API
-- creates this table automatically too.
CREATE TABLE IF NOT EXISTS admin_login_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT NOT NULL,
  attempted_at TEXT NOT NULL DEFAULT (datetime('now'))
);
