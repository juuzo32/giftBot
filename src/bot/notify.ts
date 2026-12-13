import type { Api } from 'grammy';
import type { InlineKeyboardMarkup } from 'grammy/types';
import { EXTERNAL_MEDIA_PREFIX } from '../api/linkPreview.ts';
import type { AppConfig, AppLanguage, GiftWithMedia, Priority, UserRow } from '../types.ts';
import { escapeHtml, formatPrice } from './format.ts';
import {
  getBotNotificationStrings,
  parseUserLanguage,
  type BotNotificationStrings,
} from './i18n.ts';

const MAX_CAPTION_LENGTH = 1024;
const NOTES_LINE_PREFIX = '\n📝 ';

export interface NotifyGroupGiftAddedParams {
  config: AppConfig;
  groupId: number;
  gift: GiftWithMedia;
  addedByUser: UserRow | { user_id: number; display_name: string; prefs_json?: string };
  users: ReadonlyArray<UserRow>;
  defaultCurrency: string;
  partnerLabelsJson: string;
  fetchFn?: typeof fetch;
  api?: Api;
}

function parsePartnerLabels(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, string> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof val === 'string' && val.trim().length > 0) {
        result[key] = val.trim();
      }
    }
    return result;
  } catch {
    return {};
  }
}

function formatPriorityEmoji(priority: Priority): string {
  switch (priority) {
    case 1:
      return '🔥';
    case 2:
      return '⭐';
    case 3:
      return '💡';
    case 4:
      return '🧊';
  }
}

function resolveNotificationLanguage(
  addedByUser: NotifyGroupGiftAddedParams['addedByUser'],
  users: ReadonlyArray<UserRow>,
): AppLanguage {
  if ('prefs_json' in addedByUser && typeof addedByUser.prefs_json === 'string') {
    return parseUserLanguage(addedByUser.prefs_json);
  }
  const matchedUser = users.find((u) => u.user_id === addedByUser.user_id);
  return parseUserLanguage(matchedUser?.prefs_json);
}

function resolveOwnerLabel(
  gift: GiftWithMedia,
  users: ReadonlyArray<UserRow>,
  partnerLabels: Readonly<Record<string, string>>,
  strings: BotNotificationStrings,
): string {
  if (gift.owner_type === 'shared') {
    return strings.sharedOwner;
  }
  if (gift.owner_user_id !== null) {
    const customLabel = partnerLabels[String(gift.owner_user_id)];
    if (customLabel !== undefined) {
      return `👤 ${customLabel}`;
    }
    const owner = users.find((u) => u.user_id === gift.owner_user_id);
    if (owner !== undefined) {
      return `👤 ${owner.display_name}`;
    }
    return `👤 User ${gift.owner_user_id}`;
  }
  return strings.personalOwner;
}

function getDisplayHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return rawUrl;
  }
}

function sliceWithoutBrokenSurrogate(text: string, endIndex: number): string {
  if (endIndex <= 0) {
    return '';
  }
  if (endIndex >= text.length) {
    return text;
  }
  const code = text.charCodeAt(endIndex - 1);
  if (code >= 0xd800 && code <= 0xdbff) {
    return text.slice(0, endIndex - 1);
  }
  return text.slice(0, endIndex);
}

function truncateNotesForHtmlBudget(rawNotes: string, maxHtmlLen: number): string | null {
  const trimmed = rawNotes.trim();
  if (trimmed.length === 0 || maxHtmlLen <= 0) {
    return null;
  }
  if (escapeHtml(trimmed).length <= maxHtmlLen) {
    return trimmed;
  }

  let lo = 0;
  let hi = trimmed.length;
  let best = '';
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const prefix = sliceWithoutBrokenSurrogate(trimmed, mid).trimEnd();
    const candidate = prefix.length > 0 ? `${prefix}…` : '';
    if (candidate.length === 0) {
      lo = mid + 1;
      continue;
    }
    if (escapeHtml(candidate).length <= maxHtmlLen) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best.length > 0 ? best : null;
}

function buildNotificationHtml(
  params: NotifyGroupGiftAddedParams,
  strings: BotNotificationStrings,
): string {
  const { gift, addedByUser, users, defaultCurrency, partnerLabelsJson } = params;
  const partnerLabels = parsePartnerLabels(partnerLabelsJson);
  const adderName = partnerLabels[String(addedByUser.user_id)] ?? addedByUser.display_name;
  const priorityEmoji = formatPriorityEmoji(gift.priority);
  const ownerLabel = resolveOwnerLabel(gift, users, partnerLabels, strings);

  const headerLine = `🎁 <b>${strings.newGiftAddedBy(escapeHtml(adderName))}</b>`;
  const titleLine = `<b>${escapeHtml(gift.title)}</b>`;

  const metaParts = [priorityEmoji, escapeHtml(ownerLabel)];
  if (gift.price_minor !== null) {
    metaParts.push(
      `💰 ${escapeHtml(formatPrice(gift.price_minor, gift.currency, defaultCurrency))}`,
    );
  }
  const metaLine = metaParts.join(' · ');

  const urlLine =
    gift.url !== null && gift.url.trim().length > 0
      ? `🔗 <a href="${escapeHtml(gift.url)}">${escapeHtml(getDisplayHost(gift.url))}</a>`
      : null;

  const baseLines = [headerLine, '', titleLine, metaLine];
  if (urlLine !== null) {
    baseLines.push(urlLine);
  }

  let notesLine: string | null = null;
  if (gift.notes !== null && gift.notes.trim().length > 0) {
    const baseLength = baseLines.join('\n').length;
    const maxNotesHtmlLen = MAX_CAPTION_LENGTH - baseLength - NOTES_LINE_PREFIX.length;
    const truncated = truncateNotesForHtmlBudget(gift.notes, maxNotesHtmlLen);
    if (truncated !== null) {
      notesLine = `📝 ${escapeHtml(truncated)}`;
    }
  }

  const lines = [headerLine, '', titleLine, metaLine];
  if (notesLine !== null) {
    lines.push(notesLine);
  }
  if (urlLine !== null) {
    lines.push(urlLine);
  }
  return lines.join('\n');
}

function buildNotificationReplyMarkup(
  config: AppConfig,
  giftId: number,
  strings: BotNotificationStrings,
): InlineKeyboardMarkup {
  const url = `https://t.me/${config.botInfo.username}/${config.miniAppShortName}?startapp=gift_${giftId}`;
  return {
    inline_keyboard: [[{ text: strings.openGiftButton, url }]],
  };
}

async function callTelegramBotApi(
  botToken: string,
  method: 'sendPhoto' | 'sendMessage',
  body: Record<string, unknown>,
  fetchFn: typeof fetch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const endpoint = `https://api.telegram.org/bot${botToken}/${method}`;
  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  let parsed: { ok?: boolean; description?: string; error_code?: number } | null = null;
  try {
    parsed = (await res.json()) as { ok?: boolean; description?: string; error_code?: number };
  } catch {
    parsed = null;
  }

  if (res.ok && parsed?.ok === true) {
    return { ok: true };
  }

  const detail = parsed?.description ?? res.statusText ?? `HTTP ${res.status}`;
  return { ok: false, error: `HTTP ${res.status}: ${detail}` };
}

/**
 * Posts a spoiler-safe "New gift added" notification to the active couple group
 * with a direct Mini App deep-link button (`?startapp=gift_<id>`).
 *
 * STRICT SPOILER GUARD: Non-group gifts (e.g. `visibility === 'secret'`) return
 * immediately without issuing any Telegram API call.
 */
export async function notifyGroupGiftAdded(params: NotifyGroupGiftAddedParams): Promise<void> {
  if (params.gift.visibility !== 'group') {
    return;
  }

  const lang = resolveNotificationLanguage(params.addedByUser, params.users);
  const strings = getBotNotificationStrings(lang);
  const html = buildNotificationHtml(params, strings);
  const replyMarkup = buildNotificationReplyMarkup(params.config, params.gift.id, strings);
  const photo = params.gift.media.find((m) => m.media_type === 'photo');

  if (params.api !== undefined) {
    if (photo !== undefined) {
      const isExternal = photo.file_id.startsWith(EXTERNAL_MEDIA_PREFIX);
      const photoRef = isExternal
        ? photo.file_id.slice(EXTERNAL_MEDIA_PREFIX.length)
        : photo.file_id;
      if (isExternal) {
        try {
          await params.api.sendPhoto(params.groupId, photoRef, {
            caption: html,
            parse_mode: 'HTML',
            reply_markup: replyMarkup,
          });
          return;
        } catch (err) {
          console.warn(
            '[giftbot] Telegram sendPhoto failed for external preview image; falling back to sendMessage:',
            err,
          );
        }
      } else {
        await params.api.sendPhoto(params.groupId, photoRef, {
          caption: html,
          parse_mode: 'HTML',
          reply_markup: replyMarkup,
        });
        return;
      }
    }

    await params.api.sendMessage(params.groupId, html, {
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
      link_preview_options: { is_disabled: true },
    });
    return;
  }

  const doFetch = params.fetchFn ?? fetch;

  if (photo !== undefined) {
    const isExternal = photo.file_id.startsWith(EXTERNAL_MEDIA_PREFIX);
    const photoRef = isExternal
      ? photo.file_id.slice(EXTERNAL_MEDIA_PREFIX.length)
      : photo.file_id;
    const photoRes = await callTelegramBotApi(
      params.config.telegramBotToken,
      'sendPhoto',
      {
        chat_id: params.groupId,
        photo: photoRef,
        caption: html,
        parse_mode: 'HTML',
        reply_markup: replyMarkup,
      },
      doFetch,
    );
    if (photoRes.ok) {
      return;
    }
    if (isExternal) {
      console.warn(
        `[giftbot] Telegram sendPhoto failed for external preview image (${photoRes.error}); falling back to sendMessage`,
      );
    } else {
      throw new Error(`Telegram sendPhoto failed: ${photoRes.error}`);
    }
  }

  const msgRes = await callTelegramBotApi(
    params.config.telegramBotToken,
    'sendMessage',
    {
      chat_id: params.groupId,
      text: html,
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
      link_preview_options: { is_disabled: true },
    },
    doFetch,
  );
  if (!msgRes.ok) {
    throw new Error(`Telegram sendMessage failed: ${msgRes.error}`);
  }
}
