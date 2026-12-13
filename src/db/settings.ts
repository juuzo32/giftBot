import type {
  GroupSettingsRow,
  SettingsRepository,
  UpdateGroupSettingsInput,
  UpsertUserInput,
  UserRow,
} from '../types.ts';

const USER_COLUMNS =
  'user_id, username, display_name, dm_chat_id, timezone, prefs_json, created_at';

const GROUP_SETTINGS_COLUMNS =
  'id, active_group_id, active_panel_message_id, default_currency, auto_capture_mode, photo_prompt, partner_labels_json, updated_at';

function normalizeCurrency(currency: string): string {
  const normalized = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalized)) {
    throw new Error(`Invalid ISO 4217 currency code: "${currency}"`);
  }
  return normalized;
}

function assertSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`${name} must be a safe integer, got: ${String(value)}`);
  }
}

export function createSettingsRepository(db: D1Database): SettingsRepository {
  async function getGroupSettings(): Promise<GroupSettingsRow | null> {
    return db
      .prepare(`SELECT ${GROUP_SETTINGS_COLUMNS} FROM group_settings WHERE id = 1`)
      .first<GroupSettingsRow>();
  }

  async function ensureGroupSettings(
    seedGroupId: number,
    defaultCurrency: string,
  ): Promise<GroupSettingsRow> {
    assertSafeInteger(seedGroupId, 'seedGroupId');
    const currency = normalizeCurrency(defaultCurrency);

    await db
      .prepare(
        `INSERT OR IGNORE INTO group_settings (id, active_group_id, default_currency)
         VALUES (1, ?, ?)`,
      )
      .bind(seedGroupId, currency)
      .run();

    const row = await getGroupSettings();
    if (row === null) {
      throw new Error('Failed to load group_settings row (id = 1) after INSERT OR IGNORE');
    }
    return row;
  }

  async function updateGroupSettings(
    patch: UpdateGroupSettingsInput,
  ): Promise<GroupSettingsRow> {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (patch.defaultCurrency !== undefined) {
      clauses.push('default_currency = ?');
      params.push(normalizeCurrency(patch.defaultCurrency));
    }
    if (patch.autoCaptureMode !== undefined) {
      clauses.push('auto_capture_mode = ?');
      params.push(patch.autoCaptureMode);
    }
    if (patch.photoPrompt !== undefined) {
      clauses.push('photo_prompt = ?');
      params.push(patch.photoPrompt);
    }
    if (patch.partnerLabelsJson !== undefined) {
      clauses.push('partner_labels_json = ?');
      params.push(patch.partnerLabelsJson);
    }

    if (clauses.length > 0) {
      const result = await db
        .prepare(
          `UPDATE group_settings
           SET ${clauses.join(', ')}, updated_at = datetime('now')
           WHERE id = 1`,
        )
        .bind(...params)
        .run();

      if (result.meta.changes !== 1) {
        throw new Error(
          'Cannot update group_settings: singleton row (id = 1) has not been initialized',
        );
      }
    }

    const row = await getGroupSettings();
    if (row === null) {
      throw new Error(
        'Cannot read group_settings: singleton row (id = 1) has not been initialized',
      );
    }
    return row;
  }

  async function setActivePanelMessageId(messageId: number | null): Promise<void> {
    if (messageId !== null) {
      assertSafeInteger(messageId, 'messageId');
    }

    const result = await db
      .prepare(
        `UPDATE group_settings
         SET active_panel_message_id = ?, updated_at = datetime('now')
         WHERE id = 1`,
      )
      .bind(messageId)
      .run();

    if (result.meta.changes !== 1) {
      throw new Error(
        'Cannot set active_panel_message_id: singleton row (id = 1) has not been initialized',
      );
    }
  }

  async function migrateGroupId(oldGroupId: number, newGroupId: number): Promise<void> {
    assertSafeInteger(oldGroupId, 'oldGroupId');
    assertSafeInteger(newGroupId, 'newGroupId');

    const results = await db.batch([
      db
        .prepare(
          `UPDATE group_settings
           SET active_group_id = ?, active_panel_message_id = NULL, updated_at = datetime('now')
           WHERE id = 1 AND active_group_id = ?`,
        )
        .bind(newGroupId, oldGroupId),
      db
        .prepare('UPDATE gifts SET source_chat_id = ? WHERE source_chat_id = ?')
        .bind(newGroupId, oldGroupId),
      db
        .prepare('UPDATE gift_messages SET chat_id = ? WHERE chat_id = ?')
        .bind(newGroupId, oldGroupId),
    ]);

    if (results[0]?.meta.changes !== 1) {
      throw new Error(
        `migrateGroupId failed: group_settings (id = 1) did not match active_group_id=${oldGroupId}`,
      );
    }
  }

  async function upsertUser(input: UpsertUserInput): Promise<UserRow> {
    assertSafeInteger(input.userId, 'userId');
    if (input.dmChatId !== undefined && input.dmChatId !== null) {
      assertSafeInteger(input.dmChatId, 'dmChatId');
    }
    const displayName = input.displayName.trim();
    if (displayName.length === 0) {
      throw new Error('upsertUser requires a non-empty displayName');
    }

    const hasUsername = input.username !== undefined ? 1 : 0;
    const usernameValue = input.username ?? null;
    const dmChatIdValue = input.dmChatId ?? null;
    const timezoneValue = input.timezone !== undefined ? input.timezone.trim() : null;
    if (timezoneValue !== null && timezoneValue.length === 0) {
      throw new Error('upsertUser timezone cannot be empty when provided');
    }

    await db
      .prepare(
        `INSERT INTO users (user_id, username, display_name, dm_chat_id, timezone)
         VALUES (?, ?, ?, ?, COALESCE(?, 'Europe/Chisinau'))
         ON CONFLICT(user_id) DO UPDATE SET
           username = CASE WHEN ? = 1 THEN excluded.username ELSE users.username END,
           display_name = excluded.display_name,
           dm_chat_id = COALESCE(excluded.dm_chat_id, users.dm_chat_id),
           timezone = COALESCE(?, users.timezone)`,
      )
      .bind(
        input.userId,
        usernameValue,
        displayName,
        dmChatIdValue,
        timezoneValue,
        hasUsername,
        timezoneValue,
      )
      .run();

    const user = await getUserById(input.userId);
    if (user === null) {
      throw new Error(`Failed to load user ${input.userId} after upsert`);
    }
    return user;
  }

  async function updateUserPrefs(userId: number, prefsJson: string): Promise<UserRow> {
    assertSafeInteger(userId, 'userId');

    const result = await db
      .prepare('UPDATE users SET prefs_json = ? WHERE user_id = ?')
      .bind(prefsJson, userId)
      .run();

    if (result.meta.changes !== 1) {
      throw new Error(`Cannot update prefs_json: user ${userId} does not exist`);
    }

    const user = await getUserById(userId);
    if (user === null) {
      throw new Error(`Failed to load user ${userId} after updating prefs_json`);
    }
    return user;
  }

  async function getUserById(userId: number): Promise<UserRow | null> {
    assertSafeInteger(userId, 'userId');
    return db
      .prepare(`SELECT ${USER_COLUMNS} FROM users WHERE user_id = ?`)
      .bind(userId)
      .first<UserRow>();
  }

  async function listUsers(): Promise<UserRow[]> {
    const res = await db
      .prepare(`SELECT ${USER_COLUMNS} FROM users ORDER BY user_id ASC`)
      .all<UserRow>();
    return res.results;
  }

  async function getPartner(userId: number): Promise<UserRow | null> {
    assertSafeInteger(userId, 'userId');
    return db
      .prepare(`SELECT ${USER_COLUMNS} FROM users WHERE user_id != ? ORDER BY user_id ASC LIMIT 1`)
      .bind(userId)
      .first<UserRow>();
  }

  return {
    ensureGroupSettings,
    getGroupSettings,
    updateGroupSettings,
    setActivePanelMessageId,
    migrateGroupId,
    upsertUser,
    updateUserPrefs,
    getUserById,
    listUsers,
    getPartner,
  };
}
