import type { SessionsRepository } from '../types.ts';

interface SessionLookupRow {
  state_json: string;
  is_expired: number;
}

function assertSessionKey(sessionKey: string): void {
  if (sessionKey.trim().length === 0) {
    throw new Error('sessionKey must be a non-empty string');
  }
}

export function createSessionsRepository(db: D1Database): SessionsRepository {
  async function get<T = unknown>(sessionKey: string): Promise<T | null> {
    assertSessionKey(sessionKey);

    const row = await db
      .prepare(
        `SELECT state_json, (expires_at <= datetime('now')) AS is_expired
         FROM bot_sessions
         WHERE session_key = ?`,
      )
      .bind(sessionKey)
      .first<SessionLookupRow>();

    if (row === null) {
      return null;
    }

    if (row.is_expired === 1) {
      await db
        .prepare(
          `DELETE FROM bot_sessions
           WHERE session_key = ? AND expires_at <= datetime('now')`,
        )
        .bind(sessionKey)
        .run();
      return null;
    }

    try {
      return JSON.parse(row.state_json) as T;
    } catch (err) {
      throw new Error(`Corrupted JSON payload in bot_sessions for key "${sessionKey}"`, {
        cause: err,
      });
    }
  }

  async function set<T>(sessionKey: string, payload: T, ttlSeconds: number): Promise<void> {
    assertSessionKey(sessionKey);
    if (!Number.isFinite(ttlSeconds)) {
      throw new RangeError(`ttlSeconds must be a finite number, got: ${String(ttlSeconds)}`);
    }

    const stateJson = JSON.stringify(payload);
    if (stateJson === undefined) {
      throw new TypeError(`Session payload for key "${sessionKey}" is not JSON-serializable`);
    }

    const truncatedSeconds = Math.trunc(ttlSeconds);
    const modifier = `${truncatedSeconds >= 0 ? '+' : ''}${truncatedSeconds} seconds`;

    await db
      .prepare(
        `INSERT INTO bot_sessions (session_key, state_json, expires_at)
         VALUES (?, ?, datetime('now', ?))
         ON CONFLICT(session_key) DO UPDATE SET
           state_json = excluded.state_json,
           expires_at = excluded.expires_at`,
      )
      .bind(sessionKey, stateJson, modifier)
      .run();
  }

  async function remove(sessionKey: string): Promise<void> {
    assertSessionKey(sessionKey);
    await db
      .prepare('DELETE FROM bot_sessions WHERE session_key = ?')
      .bind(sessionKey)
      .run();
  }

  async function purgeExpired(): Promise<number> {
    const result = await db
      .prepare(`DELETE FROM bot_sessions WHERE expires_at <= datetime('now')`)
      .run();
    return result.meta.changes;
  }

  return {
    get,
    set,
    delete: remove,
    purgeExpired,
  };
}
