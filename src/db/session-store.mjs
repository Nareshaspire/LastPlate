import session from 'express-session';

export class SqliteSessionStore extends session.Store {
  constructor(db, { ttlMs = 1000 * 60 * 60 * 24 * 7, pruneIntervalMs = 1000 * 60 * 15 } = {}) {
    super();
    this.db = db;
    this.ttlMs = ttlMs;
    this.pruneTimer = setInterval(() => {
      this.pruneExpired();
    }, pruneIntervalMs);
    this.pruneTimer.unref?.();
  }

  get(sid, callback) {
    try {
      const now = Date.now();
      const row = this.db.prepare('SELECT sess, expired_at FROM sessions WHERE sid = ?').get(sid);
      if (!row) return callback(null, null);
      if (row.expired_at <= now) {
        this.db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
        return callback(null, null);
      }
      return callback(null, JSON.parse(row.sess));
    } catch (error) {
      return callback(error);
    }
  }

  set(sid, sess, callback) {
    try {
      const expires = sess?.cookie?.expires
        ? new Date(sess.cookie.expires).getTime()
        : Date.now() + this.ttlMs;
      this.db.prepare(`
        INSERT INTO sessions (sid, sess, expired_at)
        VALUES (?, ?, ?)
        ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expired_at = excluded.expired_at
      `).run(sid, JSON.stringify(sess), expires);
      return callback?.(null);
    } catch (error) {
      return callback?.(error);
    }
  }

  destroy(sid, callback) {
    try {
      this.db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
      return callback?.(null);
    } catch (error) {
      return callback?.(error);
    }
  }

  touch(sid, sess, callback) {
    return this.set(sid, sess, callback);
  }

  length(callback) {
    try {
      const row = this.db.prepare('SELECT COUNT(*) AS count FROM sessions WHERE expired_at > ?').get(Date.now());
      return callback(null, Number(row?.count || 0));
    } catch (error) {
      return callback(error);
    }
  }

  pruneExpired() {
    try {
      this.db.prepare('DELETE FROM sessions WHERE expired_at <= ?').run(Date.now());
    } catch {
      // Ignore cleanup errors if DB is closing
    }
  }

  close() {
    clearInterval(this.pruneTimer);
  }
}
