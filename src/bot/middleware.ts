import type { MiddlewareFn } from 'grammy';
import type { AppConfig, BotContext, Repositories } from '../types.ts';
import { sweepExpiredEphemeralMessages } from './cleanup.ts';

/**
 * Injects application configuration, D1 repositories, and the currently active
 * couple group ID (ensuring the singleton `group_settings` row exists) into
 * every incoming grammY context.
 */
export function createDependenciesMiddleware(
  config: AppConfig,
  repos: Repositories,
): MiddlewareFn<BotContext> {
  return async (ctx, next) => {
    ctx.appConfig = config;
    ctx.repos = repos;

    const settings = await repos.settings.ensureGroupSettings(
      config.allowedGroupId,
      config.defaultCurrency,
    );
    ctx.activeGroupId = settings.active_group_id;

    await next();
  };
}

/**
 * Enforces strict fail-closed access control for the 2-user couple bot:
 * 1. Handles Telegram group -> supergroup chat ID migration atomically.
 * 2. Automatically leaves any unauthorized group/supergroup/channel the bot is added to.
 * 3. Silently drops updates from non-allowlisted users or non-allowlisted chats
 *    (returning HTTP 200 to Telegram without sending any reply).
 * 4. Upserts the authorized user (recording `dm_chat_id` when interacting in DM).
 */
export function createAccessControlMiddleware(): MiddlewareFn<BotContext> {
  return async (ctx, next) => {
    // 1. Supergroup migration handling
    const migratedChatId = ctx.msg?.migrate_to_chat_id;
    if (migratedChatId !== undefined && ctx.chat?.id === ctx.activeGroupId) {
      const previousGroupId = ctx.activeGroupId;
      await ctx.repos.settings.migrateGroupId(previousGroupId, migratedChatId);
      ctx.activeGroupId = migratedChatId;
      console.log(
        JSON.stringify({
          event: 'supergroup_migrated',
          previousGroupId,
          newGroupId: migratedChatId,
          notice: `Update ALLOWED_GROUP_ID to ${migratedChatId} in your Worker secrets/vars.`,
        }),
      );
      return;
    }

    // 2. Auto-leave unrelated groups/supergroups/channels
    if (
      ctx.myChatMember !== undefined &&
      ctx.chat !== undefined &&
      ctx.chat.type !== 'private' &&
      ctx.chat.id !== ctx.activeGroupId
    ) {
      const status = ctx.myChatMember.new_chat_member.status;
      if (status === 'member' || status === 'administrator') {
        await ctx.api.leaveChat(ctx.chat.id);
      }
      return;
    }

    // 3. Fail-closed user & chat allowlist
    const from = ctx.from;
    if (from === undefined || !ctx.appConfig.allowedUserIds.includes(from.id)) {
      return;
    }

    const chat = ctx.chat;
    const isAllowedChat =
      chat !== undefined && (chat.type === 'private' || chat.id === ctx.activeGroupId);
    if (!isAllowedChat) {
      return;
    }

    // 4. Upsert authorized user record
    const displayName =
      [from.first_name, from.last_name].filter(Boolean).join(' ').trim() ||
      from.username ||
      String(from.id);

    await ctx.repos.settings.upsertUser({
      userId: from.id,
      username: from.username ?? null,
      displayName,
      dmChatId: chat.type === 'private' ? chat.id : undefined,
      timezone: ctx.appConfig.defaultTimezone,
    });

    // 5. Lazily sweep expired ephemeral messages on active group traffic
    if (chat.id === ctx.activeGroupId) {
      await sweepExpiredEphemeralMessages(ctx.api, ctx.repos, 10);
    }

    await next();
  };
}
