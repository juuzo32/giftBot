import { GrammyError } from 'grammy';
import type { Api } from 'grammy';
import type { BotContext, Repositories } from '../types.ts';

function isMessageNotFoundError(description: string): boolean {
  const lower = description.toLowerCase();
  return (
    lower.includes('message to delete not found') ||
    lower.includes('message not found')
  );
}

function isNonFatalDeletePermissionError(description: string): boolean {
  const lower = description.toLowerCase();
  return (
    lower.includes("message can't be deleted") ||
    lower.includes('not enough rights')
  );
}

function isNonFatalReactionError(description: string): boolean {
  const lower = description.toLowerCase();
  return (
    lower.includes('message to react not found') ||
    lower.includes('message not found') ||
    lower.includes('reaction_invalid') ||
    lower.includes('reactions_too_many') ||
    lower.includes('reaction is not available')
  );
}

/**
 * Attempts to delete a Telegram message. Returns `true` if deleted, `false` if
 * Telegram rejected it with a known non-fatal error (not found or missing
 * permissions). Permission failures are logged explicitly; unexpected errors
 * are rethrown.
 */
export async function tryDeleteMessage(
  api: Api,
  chatId: number,
  messageId: number,
): Promise<boolean> {
  try {
    await api.deleteMessage(chatId, messageId);
    return true;
  } catch (err) {
    if (err instanceof GrammyError) {
      if (isMessageNotFoundError(err.description)) {
        return false;
      }
      if (isNonFatalDeletePermissionError(err.description)) {
        console.warn(
          JSON.stringify({
            event: 'delete_message_permission_failed',
            chatId,
            messageId,
            errorCode: err.error_code,
            description: err.description,
          }),
        );
        return false;
      }
    }
    throw err;
  }
}

/**
 * Attempts to set an emoji reaction on a Telegram message. Returns `true` if
 * applied, `false` if Telegram rejected it with a known reaction-unsupported
 * or message-not-found 400 error (logged explicitly). Unexpected errors are
 * rethrown.
 */
export async function trySetReaction(
  api: Api,
  chatId: number,
  messageId: number,
  emoji: '🎉' | '👍',
): Promise<boolean> {
  try {
    await api.setMessageReaction(chatId, messageId, [{ type: 'emoji', emoji }]);
    return true;
  } catch (err) {
    if (
      err instanceof GrammyError &&
      err.error_code === 400 &&
      isNonFatalReactionError(err.description)
    ) {
      console.warn(
        JSON.stringify({
          event: 'set_reaction_failed',
          chatId,
          messageId,
          emoji,
          errorCode: err.error_code,
          description: err.description,
        }),
      );
      return false;
    }
    throw err;
  }
}

/**
 * Maintains a single active panel message in the couple group chat: deletes the
 * previous tracked panel message (if any and distinct) and persists the new
 * `active_panel_message_id`. No-op outside the active group.
 */
export async function replaceGroupPanel(
  ctx: BotContext,
  newPanelMessageId: number,
): Promise<void> {
  if (ctx.chat?.id !== ctx.activeGroupId) {
    return;
  }

  const settings = await ctx.repos.settings.getGroupSettings();
  const oldId = settings?.active_panel_message_id ?? null;
  if (oldId !== null && oldId !== newPanelMessageId) {
    await tryDeleteMessage(ctx.api, ctx.activeGroupId, oldId);
  }

  await ctx.repos.settings.setActivePanelMessageId(newPanelMessageId);
}

/**
 * Deletes expired ephemeral bot messages (such as ignored capture prompts) and
 * removes their tracking rows from D1. Returns the number of swept rows.
 */
export async function sweepExpiredEphemeralMessages(
  api: Api,
  repos: Repositories,
  limit = 20,
): Promise<number> {
  const expired = await repos.ephemeral.listExpired(limit);
  for (const row of expired) {
    await tryDeleteMessage(api, row.chat_id, row.message_id);
    await repos.ephemeral.remove(row.chat_id, row.message_id);
  }
  return expired.length;
}
