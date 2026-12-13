import { GrammyError, InlineKeyboard } from 'grammy';
import type { Bot } from 'grammy';
import type { Message } from 'grammy/types';
import type {
  BotContext,
  ForceReplyEditSession,
  GroupSettingsRow,
  NewGiftMediaInput,
  PendingCaptureSession,
  Priority,
} from '../../types.ts';
import {
  buildGroupDetailKeyboard,
  buildQuickSaveKeyboard,
  escapeHtml,
  extractFirstUrl,
  formatGiftCardHtml,
  formatPriority,
  normalizeUrl,
  parsePriceInput,
} from '../format.ts';
import { tryDeleteMessage, trySetReaction } from '../cleanup.ts';

const PENDING_CAPTURE_TTL_SECONDS = 600;
const GIFT_TAG_RE = /(?:^|\s)#gift(?:\b|$)/gi;
const MAX_TITLE_LENGTH = 200;

const GENERIC_MEDIA_TITLES = new Set([
  'Photo gift',
  'Video gift',
  'Attachment gift',
]);

interface ParsedGiftCandidate {
  title: string;
  notes: string | null;
  url: string | null;
  normalizedUrl: string | null;
  priceMinor: number | null;
  currency: string | null;
  isGenericTitle: boolean;
}

type MediaGroupSessionLink =
  | { mode: 'pending'; sourceMessageId: number }
  | { mode: 'saved'; giftId: number };

function isMessageNotModifiedError(err: unknown): boolean {
  return (
    err instanceof GrammyError &&
    err.error_code === 400 &&
    err.description.toLowerCase().includes('message is not modified')
  );
}

function requireBotUsername(ctx: BotContext): string {
  const username = ctx.appConfig.botInfo.username;
  if (typeof username !== 'string' || username.trim().length === 0) {
    throw new Error('Missing botInfo.username in application configuration');
  }
  return username;
}

function pendingCaptureKey(chatId: number, sourceMessageId: number): string {
  return `cap:${chatId}:${sourceMessageId}`;
}

function pendingMediaGroupKey(chatId: number, mediaGroupId: string): string {
  return `capmg:${chatId}:${mediaGroupId}`;
}

function editSessionKey(chatId: number, userId: number): string {
  return `edit:${chatId}:${userId}`;
}

async function getActiveSettings(ctx: BotContext): Promise<GroupSettingsRow> {
  const existing = await ctx.repos.settings.getGroupSettings();
  if (existing !== null) {
    return existing;
  }
  return ctx.repos.settings.ensureGroupSettings(
    ctx.activeGroupId,
    ctx.appConfig.defaultCurrency,
  );
}

function extractMediaFromMessage(msg: Message): NewGiftMediaInput[] {
  const items: NewGiftMediaInput[] = [];
  if (msg.photo !== undefined && msg.photo.length > 0) {
    const largest = msg.photo[msg.photo.length - 1];
    items.push({
      fileId: largest.file_id,
      fileUniqueId: largest.file_unique_id,
      mediaType: 'photo',
      position: 0,
    });
  } else if (msg.video !== undefined) {
    items.push({
      fileId: msg.video.file_id,
      fileUniqueId: msg.video.file_unique_id,
      mediaType: 'video',
      position: 0,
    });
  } else if (msg.document !== undefined) {
    items.push({
      fileId: msg.document.file_id,
      fileUniqueId: msg.document.file_unique_id,
      mediaType: 'document',
      position: 0,
    });
  }
  return items;
}

function mergeMediaLists(
  existing: ReadonlyArray<NewGiftMediaInput>,
  incoming: ReadonlyArray<NewGiftMediaInput>,
): NewGiftMediaInput[] {
  const seen = new Set(existing.map((m) => m.fileUniqueId));
  const merged = existing.map((m, idx) => ({ ...m, position: idx }));
  for (const item of incoming) {
    if (!seen.has(item.fileUniqueId)) {
      seen.add(item.fileUniqueId);
      merged.push({ ...item, position: merged.length });
    }
  }
  return merged;
}

function deriveTitleFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./, '');
    const segments = parsed.pathname
      .split('/')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (segments.length > 0) {
      const lastRaw = segments[segments.length - 1];
      let decoded = lastRaw;
      try {
        decoded = decodeURIComponent(lastRaw);
      } catch {
        decoded = lastRaw;
      }
      const cleaned = decoded
        .replace(/\.[a-z0-9]{2,5}$/i, '')
        .replace(/[-_]+/g, ' ')
        .trim();
      if (cleaned.length >= 3 && !/^\d+$/.test(cleaned)) {
        const candidate = `${cleaned} (${host})`;
        return candidate.length > MAX_TITLE_LENGTH
          ? `${candidate.slice(0, MAX_TITLE_LENGTH - 1)}…`
          : candidate;
      }
    }
    return host;
  } catch {
    return rawUrl.slice(0, MAX_TITLE_LENGTH);
  }
}

function stripTrailingPrice(
  text: string,
  defaultCurrency: string,
): {
  remaining: string;
  priceMinor: number | null;
  currency: string | null;
} {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return { remaining: '', priceMinor: null, currency: null };
  }

  // Case 1: Whole remaining string is a valid price (e.g. "/add https://example.com 450")
  const wholeParsed = parsePriceInput(trimmed, defaultCurrency);
  if (wholeParsed !== null) {
    return {
      remaining: '',
      priceMinor: wholeParsed.priceMinor,
      currency: wholeParsed.currency,
    };
  }

  // Case 2: Trailing price with explicit currency symbol or 3-letter currency / lei
  // Examples: "AirPods Pro 450 MDL", "Ceramic mug $25", "Lego 49.99 EUR", "Candle 250 lei"
  const explicitCurrencyTrailing =
    /^(.*?)(?:\s*[-|~–—]\s*|\s+)((?:[$€£]\s*\d[\d .,]*(?:\d)?)|(?:\d[\d .,]*(?:\d)?\s*(?:[$€£]|[A-Za-z]{3})))$/.exec(
      trimmed,
    );
  if (explicitCurrencyTrailing !== null) {
    const parsed = parsePriceInput(explicitCurrencyTrailing[2], defaultCurrency);
    if (parsed !== null) {
      return {
        remaining: explicitCurrencyTrailing[1].trim(),
        priceMinor: parsed.priceMinor,
        currency: parsed.currency,
      };
    }
  }

  // Case 3: Trailing bare price after explicit delimiter ("Coffee maker - 1200")
  const delimitedBareTrailing = /^(.*?)\s*[-|~–—]\s*(\d[\d .,]*(?:\d)?)$/.exec(trimmed);
  if (delimitedBareTrailing !== null) {
    const parsed = parsePriceInput(delimitedBareTrailing[2], defaultCurrency);
    if (parsed !== null) {
      return {
        remaining: delimitedBareTrailing[1].trim(),
        priceMinor: parsed.priceMinor,
        currency: parsed.currency,
      };
    }
  }

  // Case 4: Trailing decimal price without currency ("Mug 49.99")
  const decimalBareTrailing = /^(.*?)\s+(\d+(?:[ ,]\d{3})*[.,]\d{2})$/.exec(trimmed);
  if (decimalBareTrailing !== null) {
    const parsed = parsePriceInput(decimalBareTrailing[2], defaultCurrency);
    if (parsed !== null) {
      return {
        remaining: decimalBareTrailing[1].trim(),
        priceMinor: parsed.priceMinor,
        currency: parsed.currency,
      };
    }
  }

  return { remaining: trimmed, priceMinor: null, currency: null };
}

function parseGiftCandidate(
  rawText: string,
  defaultCurrency: string,
  media: ReadonlyArray<NewGiftMediaInput>,
  documentFileName?: string,
): ParsedGiftCandidate | null {
  const withoutTag = rawText.replace(GIFT_TAG_RE, ' ').trim();
  const url = extractFirstUrl(withoutTag);
  const normalizedUrl = url !== null ? normalizeUrl(url) : null;

  let textWithoutUrl = withoutTag;
  if (url !== null) {
    textWithoutUrl = textWithoutUrl.replace(url, ' ').trim();
  }

  const lines = textWithoutUrl
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0);

  let priceMinor: number | null = null;
  let currency: string | null = null;

  if (lines.length > 0) {
    // Check last line for trailing price first, then first line if multiline
    const lastIdx = lines.length - 1;
    const fromLast = stripTrailingPrice(lines[lastIdx], defaultCurrency);
    if (fromLast.priceMinor !== null) {
      priceMinor = fromLast.priceMinor;
      currency = fromLast.currency;
      if (fromLast.remaining.length > 0) {
        lines[lastIdx] = fromLast.remaining;
      } else {
        lines.splice(lastIdx, 1);
      }
    } else if (lines.length > 1) {
      const fromFirst = stripTrailingPrice(lines[0], defaultCurrency);
      if (fromFirst.priceMinor !== null) {
        priceMinor = fromFirst.priceMinor;
        currency = fromFirst.currency;
        if (fromFirst.remaining.length > 0) {
          lines[0] = fromFirst.remaining;
        } else {
          lines.splice(0, 1);
        }
      }
    }
  }

  let title = '';
  let notes: string | null = null;
  let isGenericTitle = false;

  if (lines.length > 0) {
    title =
      lines[0].length > MAX_TITLE_LENGTH
        ? `${lines[0].slice(0, MAX_TITLE_LENGTH - 1)}…`
        : lines[0];
    if (lines.length > 1) {
      notes = lines.slice(1).join('\n');
    }
  } else if (url !== null) {
    title = deriveTitleFromUrl(url);
  } else if (media.length > 0) {
    if (media[0].mediaType === 'photo') {
      title = 'Photo gift';
      isGenericTitle = true;
    } else if (media[0].mediaType === 'video') {
      title = 'Video gift';
      isGenericTitle = true;
    } else if (documentFileName !== undefined && documentFileName.trim().length > 0) {
      title = documentFileName.trim().slice(0, MAX_TITLE_LENGTH);
    } else {
      title = 'Attachment gift';
      isGenericTitle = true;
    }
  } else {
    return null;
  }

  return {
    title,
    notes,
    url,
    normalizedUrl,
    priceMinor,
    currency,
    isGenericTitle,
  };
}

function isCommandMessage(msg: Message): boolean {
  const text = msg.text ?? msg.caption ?? '';
  if (text.trimStart().startsWith('/')) {
    return true;
  }
  const entities = msg.entities ?? msg.caption_entities ?? [];
  return entities.some((e) => e.type === 'bot_command' && e.offset === 0);
}

function truncatePreview(text: string, maxLen: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLen) {
    return collapsed;
  }
  return `${collapsed.slice(0, maxLen - 1)}…`;
}

async function handleAddGift(ctx: BotContext, argsText: string): Promise<void> {
  if (ctx.from === undefined || ctx.chat === undefined || ctx.msg === undefined) {
    throw new Error('Missing required message context on /add');
  }

  const replyMsg = ctx.msg.reply_to_message;
  const replyText = replyMsg?.text ?? replyMsg?.caption ?? '';
  const combinedText = [argsText.trim(), replyText.trim()]
    .filter((s) => s.length > 0)
    .join('\n');

  const ownMedia = extractMediaFromMessage(ctx.msg);
  const replyMedia = replyMsg !== undefined ? extractMediaFromMessage(replyMsg) : [];
  const media = mergeMediaLists(ownMedia, replyMedia);
  const docName = ctx.msg.document?.file_name ?? replyMsg?.document?.file_name;

  const settings = await getActiveSettings(ctx);
  const candidate = parseGiftCandidate(
    combinedText,
    settings.default_currency,
    media,
    docName,
  );

  if (candidate === null) {
    await ctx.reply(
      'Send <code>/add &lt;title or link&gt; [price]</code>, or reply with <code>/add</code> to a message or photo.',
      { parse_mode: 'HTML' },
    );
    return;
  }

  const { gift } = await ctx.repos.gifts.createGroupGift({
    ownerType: 'user',
    ownerUserId: ctx.from.id,
    addedByUserId: ctx.from.id,
    title: candidate.title,
    notes: candidate.notes,
    priority: 3,
    priceMinor: candidate.priceMinor,
    currency: candidate.currency,
    url: candidate.url,
    normalizedUrl: candidate.normalizedUrl,
    sourceChatId: ctx.chat.id,
    sourceMessageId: replyMsg?.message_id ?? ctx.msg.message_id,
    mediaGroupId: ctx.msg.media_group_id ?? null,
    media,
  });

  const users = await ctx.repos.settings.listUsers();
  const botUsername = requireBotUsername(ctx);
  const cardHtml = formatGiftCardHtml(gift, users, settings.default_currency);
  const sent = await ctx.reply(cardHtml, {
    parse_mode: 'HTML',
    reply_markup: buildQuickSaveKeyboard(gift, botUsername),
    reply_parameters: { message_id: ctx.msg.message_id },
    link_preview_options: { is_disabled: true },
  });

  await ctx.repos.gifts.recordGiftMessage(
    sent.chat.id,
    sent.message_id,
    gift.id,
    'bot_card',
  );

  if (ctx.msg.media_group_id !== undefined) {
    await ctx.repos.sessions.set<MediaGroupSessionLink>(
      pendingMediaGroupKey(ctx.chat.id, ctx.msg.media_group_id),
      { mode: 'saved', giftId: gift.id },
      PENDING_CAPTURE_TTL_SECONDS,
    );
  }
}

async function saveOrCoalesceGroupGift(
  ctx: BotContext,
  settings: GroupSettingsRow,
  candidate: ParsedGiftCandidate,
  media: ReadonlyArray<NewGiftMediaInput>,
  mediaGroupId: string | null,
): Promise<void> {
  if (ctx.from === undefined || ctx.chat === undefined || ctx.msg === undefined) {
    throw new Error('Missing required message context on group auto-capture');
  }

  const { gift, created } = await ctx.repos.gifts.createGroupGift({
    ownerType: 'user',
    ownerUserId: ctx.from.id,
    addedByUserId: ctx.from.id,
    title: candidate.title,
    notes: candidate.notes,
    priority: 3,
    priceMinor: candidate.priceMinor,
    currency: candidate.currency,
    url: candidate.url,
    normalizedUrl: candidate.normalizedUrl,
    sourceChatId: ctx.chat.id,
    sourceMessageId: ctx.msg.message_id,
    mediaGroupId,
    media,
  });

  if (mediaGroupId !== null) {
    await ctx.repos.sessions.set<MediaGroupSessionLink>(
      pendingMediaGroupKey(ctx.chat.id, mediaGroupId),
      { mode: 'saved', giftId: gift.id },
      PENDING_CAPTURE_TTL_SECONDS,
    );
  }

  const users = await ctx.repos.settings.listUsers();
  const botUsername = requireBotUsername(ctx);

  if (created) {
    const sent = await ctx.reply(
      formatGiftCardHtml(gift, users, settings.default_currency),
      {
        parse_mode: 'HTML',
        reply_markup: buildQuickSaveKeyboard(gift, botUsername),
        reply_parameters: { message_id: ctx.msg.message_id },
        link_preview_options: { is_disabled: true },
      },
    );
    await ctx.repos.gifts.recordGiftMessage(
      sent.chat.id,
      sent.message_id,
      gift.id,
      'bot_card',
    );
    return;
  }

  // Coalesced album item: update title/url/price if the earlier item lacked them,
  // and refresh the existing bot card if present.
  let latestGift = gift;
  const patch: {
    title?: string;
    notes?: string | null;
    url?: string | null;
    normalizedUrl?: string | null;
    priceMinor?: number | null;
    currency?: string | null;
  } = {};
  if (!candidate.isGenericTitle && GENERIC_MEDIA_TITLES.has(gift.title)) {
    patch.title = candidate.title;
  }
  if (gift.notes === null && candidate.notes !== null) {
    patch.notes = candidate.notes;
  }
  if (gift.url === null && candidate.url !== null) {
    patch.url = candidate.url;
    patch.normalizedUrl = candidate.normalizedUrl;
  }
  if (gift.price_minor === null && candidate.priceMinor !== null) {
    patch.priceMinor = candidate.priceMinor;
    patch.currency = candidate.currency;
  }
  if (Object.keys(patch).length > 0) {
    const updated = await ctx.repos.gifts.updateGroupGift(gift.id, patch);
    if (updated !== null) {
      latestGift = updated;
    }
  }

  const existingCard = await ctx.repos.gifts.findBotCardMessage(
    latestGift.id,
    ctx.chat.id,
  );
  if (existingCard !== null) {
    try {
      await ctx.api.editMessageText(
        existingCard.chat_id,
        existingCard.message_id,
        formatGiftCardHtml(latestGift, users, settings.default_currency),
        {
          parse_mode: 'HTML',
          reply_markup: buildQuickSaveKeyboard(latestGift, botUsername),
          link_preview_options: { is_disabled: true },
        },
      );
    } catch (err) {
      if (!isMessageNotModifiedError(err)) {
        throw err;
      }
    }
  }
}

async function editMessageHtmlSafe(
  ctx: BotContext,
  text: string,
  replyMarkup?: InlineKeyboard,
): Promise<void> {
  try {
    await ctx.editMessageText(text, {
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
      link_preview_options: { is_disabled: true },
    });
  } catch (err) {
    if (isMessageNotModifiedError(err)) {
      return;
    }
    throw err;
  }
}

export function registerCaptureHandlers(bot: Bot<BotContext>): void {
  // -------------------------------------------------------------------------
  // /add command (works in group or private DM)
  // -------------------------------------------------------------------------
  bot.command('add', async (ctx) => {
    const args = typeof ctx.match === 'string' ? ctx.match : '';
    await handleAddGift(ctx, args);
  });

  // -------------------------------------------------------------------------
  // Prompt callbacks: cp:u:<srcMsgId> | cp:s:<srcMsgId> | cp:x:<srcMsgId>
  // -------------------------------------------------------------------------
  bot.callbackQuery(/^cp:(u|s):(\d+)$/, async (ctx) => {
    if (ctx.from === undefined || ctx.chat === undefined) {
      throw new Error('Missing sender or chat on capture prompt callback');
    }

    const promptMsgId = ctx.callbackQuery.message?.message_id;
    if (promptMsgId !== undefined) {
      await ctx.repos.ephemeral.cancel(ctx.chat.id, promptMsgId);
    }

    const ownerChoice = ctx.match[1];
    const srcMsgId = Number(ctx.match[2]);
    const capKey = pendingCaptureKey(ctx.chat.id, srcMsgId);
    const session = await ctx.repos.sessions.get<PendingCaptureSession>(capKey);

    if (session === null || session.kind !== 'pending_capture') {
      await ctx.answerCallbackQuery({
        text: 'This capture prompt expired. Use /add instead.',
        show_alert: true,
      });
      await editMessageHtmlSafe(ctx, '<i>Capture prompt expired.</i>');
      return;
    }

    await ctx.repos.sessions.delete(capKey);

    const ownerType = ownerChoice === 's' ? 'shared' : 'user';
    const ownerUserId = ownerChoice === 's' ? null : ctx.from.id;

    const { gift } = await ctx.repos.gifts.createGroupGift({
      ownerType,
      ownerUserId,
      addedByUserId: ctx.from.id,
      title: session.title,
      notes: session.notes,
      priority: 3,
      priceMinor: session.priceMinor,
      currency: session.currency,
      url: session.url,
      normalizedUrl: session.normalizedUrl,
      sourceChatId: session.chatId,
      sourceMessageId: session.sourceMessageId,
      mediaGroupId: session.mediaGroupId,
      media: session.media,
    });

    if (session.mediaGroupId !== null) {
      await ctx.repos.sessions.set<MediaGroupSessionLink>(
        pendingMediaGroupKey(ctx.chat.id, session.mediaGroupId),
        { mode: 'saved', giftId: gift.id },
        PENDING_CAPTURE_TTL_SECONDS,
      );
    }

    const [settings, users] = await Promise.all([
      getActiveSettings(ctx),
      ctx.repos.settings.listUsers(),
    ]);
    const botUsername = requireBotUsername(ctx);
    const cardHtml = formatGiftCardHtml(gift, users, settings.default_currency);
    const quickSaveKb = buildQuickSaveKeyboard(gift, botUsername);

    await editMessageHtmlSafe(ctx, cardHtml, quickSaveKb);

    const cardMsg = ctx.callbackQuery.message;
    if (cardMsg !== undefined) {
      await ctx.repos.gifts.recordGiftMessage(
        ctx.chat.id,
        cardMsg.message_id,
        gift.id,
        'bot_card',
      );
    }

    await ctx.answerCallbackQuery({ text: 'Gift saved!' });
  });

  bot.callbackQuery(/^cp:x:(\d+)$/, async (ctx) => {
    if (ctx.chat === undefined) {
      throw new Error('Missing chat on capture dismiss callback');
    }

    const promptMsgId = ctx.callbackQuery.message?.message_id;
    if (promptMsgId !== undefined) {
      await ctx.repos.ephemeral.cancel(ctx.chat.id, promptMsgId);
    }

    const srcMsgId = Number(ctx.match[1]);
    const capKey = pendingCaptureKey(ctx.chat.id, srcMsgId);
    const session = await ctx.repos.sessions.get<PendingCaptureSession>(capKey);
    await ctx.repos.sessions.delete(capKey);
    if (session !== null && session.mediaGroupId !== null) {
      await ctx.repos.sessions.delete(
        pendingMediaGroupKey(ctx.chat.id, session.mediaGroupId),
      );
    }

    try {
      await ctx.deleteMessage();
    } catch (err) {
      if (err instanceof GrammyError) {
        await editMessageHtmlSafe(ctx, 'Dismissed.');
      } else {
        throw err;
      }
    }

    await ctx.answerCallbackQuery({ text: 'Dismissed' });
  });

  // -------------------------------------------------------------------------
  // Quick-Save callbacks: c:p:<id>:<1..4>, c:o:<id>:u|s, c:ok:<id>, c:u:<id>
  // -------------------------------------------------------------------------
  bot.callbackQuery(/^c:p:(\d+):([1-4])$/, async (ctx) => {
    const giftId = Number(ctx.match[1]);
    const priority = Number(ctx.match[2]) as Priority;

    const updated = await ctx.repos.gifts.updateGroupGift(giftId, { priority });
    if (updated === null) {
      await ctx.answerCallbackQuery({ text: 'Gift not found.', show_alert: true });
      return;
    }

    const [settings, users] = await Promise.all([
      getActiveSettings(ctx),
      ctx.repos.settings.listUsers(),
    ]);
    const botUsername = requireBotUsername(ctx);
    await editMessageHtmlSafe(
      ctx,
      formatGiftCardHtml(updated, users, settings.default_currency),
      buildQuickSaveKeyboard(updated, botUsername),
    );
    await ctx.answerCallbackQuery({ text: `Priority set to ${formatPriority(priority)}` });
  });

  bot.callbackQuery(/^c:o:(\d+):(u|s)$/, async (ctx) => {
    if (ctx.from === undefined) {
      throw new Error('Missing sender on quick-save owner callback');
    }

    const giftId = Number(ctx.match[1]);
    const ownerCode = ctx.match[2];
    const patch =
      ownerCode === 's'
        ? { ownerType: 'shared' as const, ownerUserId: null }
        : { ownerType: 'user' as const, ownerUserId: ctx.from.id };

    const updated = await ctx.repos.gifts.updateGroupGift(giftId, patch);
    if (updated === null) {
      await ctx.answerCallbackQuery({ text: 'Gift not found.', show_alert: true });
      return;
    }

    const [settings, users] = await Promise.all([
      getActiveSettings(ctx),
      ctx.repos.settings.listUsers(),
    ]);
    const botUsername = requireBotUsername(ctx);
    await editMessageHtmlSafe(
      ctx,
      formatGiftCardHtml(updated, users, settings.default_currency),
      buildQuickSaveKeyboard(updated, botUsername),
    );
    await ctx.answerCallbackQuery({
      text: ownerCode === 's' ? 'Assigned to Shared' : 'Assigned to Mine',
    });
  });

  bot.callbackQuery(/^c:ok:(\d+)$/, async (ctx) => {
    const giftId = Number(ctx.match[1]);
    const gift = await ctx.repos.gifts.getGroupGiftById(giftId);
    if (gift === null) {
      await ctx.answerCallbackQuery({ text: 'Gift not found.', show_alert: true });
      return;
    }

    if (ctx.chat?.id === ctx.activeGroupId) {
      const cardMsgId = ctx.callbackQuery.message?.message_id;
      if (cardMsgId !== undefined) {
        await tryDeleteMessage(ctx.api, ctx.activeGroupId, cardMsgId);
      }
      if (gift.source_message_id !== null) {
        await trySetReaction(ctx.api, ctx.activeGroupId, gift.source_message_id, '🎉');
      }
      await ctx.answerCallbackQuery({ text: '✅ Saved!' });
      return;
    }

    const [settings, users] = await Promise.all([
      getActiveSettings(ctx),
      ctx.repos.settings.listUsers(),
    ]);
    const botUsername = requireBotUsername(ctx);
    await editMessageHtmlSafe(
      ctx,
      formatGiftCardHtml(gift, users, settings.default_currency),
      buildGroupDetailKeyboard(gift, botUsername, false),
    );
    await ctx.answerCallbackQuery({ text: 'Saved!' });
  });

  bot.callbackQuery(/^c:u:(\d+)$/, async (ctx) => {
    const giftId = Number(ctx.match[1]);
    await ctx.repos.gifts.deleteGroupGift(giftId);
    if (ctx.chat?.id === ctx.activeGroupId) {
      const cardMsgId = ctx.callbackQuery.message?.message_id;
      if (cardMsgId !== undefined) {
        await tryDeleteMessage(ctx.api, ctx.activeGroupId, cardMsgId);
      }
      await ctx.answerCallbackQuery({ text: '🗑️ Gift removed.' });
      return;
    }
    await editMessageHtmlSafe(ctx, '🗑️ Undone.');
    await ctx.answerCallbackQuery({ text: 'Undone' });
  });

  // -------------------------------------------------------------------------
  // Message listener: media-caption /add and Group Auto-Capture
  // -------------------------------------------------------------------------
  bot.on('message', async (ctx, next) => {
    if (ctx.from === undefined) {
      await next();
      return;
    }

    // Support photo/video/document with caption starting with `/add` (group or DM)
    const caption = ctx.msg.caption ?? '';
    const captionAddMatch = /^\/add(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/i.exec(
      caption.trim(),
    );
    if (captionAddMatch !== null) {
      await handleAddGift(ctx, captionAddMatch[1] ?? '');
      return;
    }

    const mediaGroupId = ctx.msg.media_group_id ?? null;

    // Coalesce sibling album items for an already-saved media_group_id (group or DM)
    // before the private-chat and auto_capture_mode / photo_prompt gates.
    if (mediaGroupId !== null) {
      const mgKey = pendingMediaGroupKey(ctx.chat.id, mediaGroupId);
      const mgLink = await ctx.repos.sessions.get<MediaGroupSessionLink>(mgKey);
      if (mgLink !== null && mgLink.mode === 'saved') {
        const existingGift = await ctx.repos.gifts.getGroupGiftById(mgLink.giftId);
        if (existingGift === null) {
          await ctx.repos.sessions.delete(mgKey);
          return;
        }
        const settings = await getActiveSettings(ctx);
        const rawText = ctx.msg.text ?? ctx.msg.caption ?? '';
        const media = extractMediaFromMessage(ctx.msg);
        const siblingCandidate = parseGiftCandidate(
          rawText,
          settings.default_currency,
          media,
          ctx.msg.document?.file_name,
        );
        if (siblingCandidate !== null) {
          await saveOrCoalesceGroupGift(
            ctx,
            settings,
            siblingCandidate,
            media,
            mediaGroupId,
          );
        }
        return;
      }
    }

    // Auto-capture runs only in the active group chat
    if (ctx.chat.type === 'private' || ctx.chat.id !== ctx.activeGroupId) {
      await next();
      return;
    }

    // Never swallow commands
    if (isCommandMessage(ctx.msg)) {
      await next();
      return;
    }

    // Never swallow replies to an active ForceReply prompt
    const replyToMsgId = ctx.msg.reply_to_message?.message_id;
    if (replyToMsgId !== undefined) {
      const activeEdit = await ctx.repos.sessions.get<ForceReplyEditSession>(
        editSessionKey(ctx.chat.id, ctx.from.id),
      );
      if (activeEdit !== null && activeEdit.promptMessageId === replyToMsgId) {
        await next();
        return;
      }
    }

    const settings = await getActiveSettings(ctx);
    const rawText = ctx.msg.text ?? ctx.msg.caption ?? '';
    const hasGiftTag = /(?:^|\s)#gift(?:\b|$)/i.test(rawText);
    const hasUrl = extractFirstUrl(rawText) !== null;
    const isForwarded = ctx.msg.forward_origin !== undefined;
    const media = extractMediaFromMessage(ctx.msg);
    const hasPhoto = ctx.msg.photo !== undefined && ctx.msg.photo.length > 0;

    // Check if this message continues an already-pending media group prompt
    if (mediaGroupId !== null && !hasGiftTag) {
      const mgLink = await ctx.repos.sessions.get<MediaGroupSessionLink>(
        pendingMediaGroupKey(ctx.chat.id, mediaGroupId),
      );
      if (mgLink !== null && mgLink.mode === 'pending') {
        const capKey = pendingCaptureKey(ctx.chat.id, mgLink.sourceMessageId);
        const existingSession =
          await ctx.repos.sessions.get<PendingCaptureSession>(capKey);
        if (existingSession !== null && existingSession.kind === 'pending_capture') {
          const siblingCandidate = parseGiftCandidate(
            rawText,
            settings.default_currency,
            media,
            ctx.msg.document?.file_name,
          );
          const mergedMedia = mergeMediaLists(existingSession.media, media);
          const updatedSession: PendingCaptureSession = {
            ...existingSession,
            media: mergedMedia,
            title:
              siblingCandidate !== null &&
              !siblingCandidate.isGenericTitle &&
              GENERIC_MEDIA_TITLES.has(existingSession.title)
                ? siblingCandidate.title
                : existingSession.title,
            notes: existingSession.notes ?? siblingCandidate?.notes ?? null,
            url: existingSession.url ?? siblingCandidate?.url ?? null,
            normalizedUrl:
              existingSession.normalizedUrl ?? siblingCandidate?.normalizedUrl ?? null,
            priceMinor: existingSession.priceMinor ?? siblingCandidate?.priceMinor ?? null,
            currency: existingSession.currency ?? siblingCandidate?.currency ?? null,
          };
          await ctx.repos.sessions.set(
            capKey,
            updatedSession,
            PENDING_CAPTURE_TTL_SECONDS,
          );
          return;
        }
      }
    }

    // Strict trigger check: never capture casual text chat
    if (settings.auto_capture_mode === 'off' && !hasGiftTag) {
      await next();
      return;
    }

    const shouldTrigger =
      hasGiftTag ||
      hasUrl ||
      isForwarded ||
      (hasPhoto && (settings.photo_prompt === 1 || hasGiftTag));

    if (!shouldTrigger) {
      await next();
      return;
    }

    const candidate = parseGiftCandidate(
      rawText,
      settings.default_currency,
      media,
      ctx.msg.document?.file_name,
    );
    if (candidate === null) {
      await next();
      return;
    }

    // Immediate auto-save when `#gift` tag is present or auto_capture_mode === 'auto'
    if (hasGiftTag || settings.auto_capture_mode === 'auto') {
      await saveOrCoalesceGroupGift(ctx, settings, candidate, media, mediaGroupId);
      return;
    }

    // Prompt mode: store PendingCaptureSession (10-min TTL) and ask user
    const pendingSession: PendingCaptureSession = {
      kind: 'pending_capture',
      chatId: ctx.chat.id,
      userId: ctx.from.id,
      sourceMessageId: ctx.msg.message_id,
      title: candidate.title,
      notes: candidate.notes,
      url: candidate.url,
      normalizedUrl: candidate.normalizedUrl,
      priceMinor: candidate.priceMinor,
      currency: candidate.currency,
      media,
      mediaGroupId,
    };

    await ctx.repos.sessions.set(
      pendingCaptureKey(ctx.chat.id, ctx.msg.message_id),
      pendingSession,
      PENDING_CAPTURE_TTL_SECONDS,
    );
    if (mediaGroupId !== null) {
      await ctx.repos.sessions.set<MediaGroupSessionLink>(
        pendingMediaGroupKey(ctx.chat.id, mediaGroupId),
        { mode: 'pending', sourceMessageId: ctx.msg.message_id },
        PENDING_CAPTURE_TTL_SECONDS,
      );
    }

    const promptKb = new InlineKeyboard()
      .text('👤 My List', `cp:u:${ctx.msg.message_id}`)
      .text('💑 Shared', `cp:s:${ctx.msg.message_id}`)
      .text('✖️ Dismiss', `cp:x:${ctx.msg.message_id}`);

    const promptMsg = await ctx.reply(
      `Save this gift?\n<i>${escapeHtml(truncatePreview(candidate.title, 80))}</i>`,
      {
        parse_mode: 'HTML',
        reply_markup: promptKb,
        reply_parameters: { message_id: ctx.msg.message_id },
      },
    );
    await ctx.repos.ephemeral.schedule(
      ctx.chat.id,
      promptMsg.message_id,
      PENDING_CAPTURE_TTL_SECONDS,
    );
  });
}
