import type { EphemeralMessageRow, EphemeralRepository } from '../types.ts';

function assertSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`${name} must be a safe integer, got: ${String(value)}`);
  }
}

export function createEphemeralRepository(db: D1Database): EphemeralRepository {
  async function schedule(chatId: number, messageId: number, ttlSeconds: number): Promise<void> {
    assertSafeInteger(chatId, 'chatId');
    assertSafeInteger(messageId, 'messageId');
    if (!Number.isFinite(ttlSeconds)) {
      throw new RangeError(`ttlSeconds must be a finite number, got: ${String(ttlSeconds)}`);
    }

    const truncatedSeconds = Math.trunc(ttlSeconds);
    const modifier = `${truncatedSeconds >= 0 ? '+' : ''}${truncatedSeconds} seconds`;

    await db
      .prepare(
        `INSERT INTO ephemeral_messages (chat_id, message_id, delete_after)
         VALUES (?, ?, datetime('now', ?))
         ON CONFLICT(chat_id, message_id) DO UPDATE SET
           delete_after = excluded.delete_after`,
      )
      .bind(chatId, messageId, modifier)
      .run();
  }

  async function deleteEntry(chatId: number, messageId: number): Promise<void> {
    assertSafeInteger(chatId, 'chatId');
    assertSafeInteger(messageId, 'messageId');

    await db
      .prepare('DELETE FROM ephemeral_messages WHERE chat_id = ? AND message_id = ?')
      .bind(chatId, messageId)
      .run();
  }

  async function listExpired(limit = 20): Promise<EphemeralMessageRow[]> {
    assertSafeInteger(limit, 'limit');
    if (limit < 1) {
      throw new RangeError(`limit must be >= 1, got: ${String(limit)}`);
    }

    const res = await db
      .prepare(
        `SELECT chat_id, message_id, delete_after
         FROM ephemeral_messages
         WHERE delete_after <= datetime('now')
         ORDER BY delete_after ASC
         LIMIT ?`,
      )
      .bind(limit)
      .all<EphemeralMessageRow>();

    return res.results;
  }

  return {
    schedule,
    cancel: deleteEntry,
    listExpired,
    remove: deleteEntry,
  };
}
