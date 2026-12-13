import { GrammyError, InlineKeyboard } from 'grammy';
import type { Bot } from 'grammy';
import type {
  BotContext,
  EditableGiftField,
  ForceReplyEditSession,
  GiftWithMedia,
  ListFilterState,
  ListOwnerFilter,
  Priority,
  UpdateGroupGiftInput,
} from '../../types.ts';
import {
  buildGroupDetailKeyboard,
  buildGroupListMessage,
  decodeListCallback,
  escapeHtml,
  extractFirstUrl,
  formatGiftCardHtml,
  formatPrice,
  formatPriority,
  normalizeUrl,
  parsePriceInput,
} from '../format.ts';
import { replaceGroupPanel, tryDeleteMessage, trySetReaction } from '../cleanup.ts';

const PAGE_SIZE = 5;
const EDIT_SESSION_TTL_SECONDS = 600;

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

function editSessionKey(chatId: number, userId: number): string {
  return `edit:${chatId}:${userId}`;
}

function getPartnerId(ctx: BotContext, userId: number): number | null {
  const other = ctx.appConfig.allowedUserIds.find((id) => id !== userId);
  return other ?? null;
}

function buildPriorityMenuKeyboard(giftId: number, currentPriority: Priority): InlineKeyboard {
  const kb = new InlineKeyboard();
  const priorities: readonly Priority[] = [1, 2, 3, 4];
  for (const prio of priorities) {
    const prefix = currentPriority === prio ? '✓ ' : '';
    kb.text(`${prefix}${formatPriority(prio)}`, `g:sp:${giftId}:${prio}`);
  }
  kb.row().text('◀️ Back', `g:v:${giftId}`);
  return kb;
}

function buildEditMenuKeyboard(giftId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text('✏️ Title', `g:ef:${giftId}:title`)
    .text('💰 Price', `g:ef:${giftId}:price`)
    .row()
    .text('📝 Note', `g:ef:${giftId}:notes`)
    .text('🔗 Link', `g:ef:${giftId}:url`)
    .row()
    .text('👤 Owner', `g:eo:${giftId}`)
    .text('🔥 Priority', `g:pm:${giftId}`)
    .row()
    .text('◀️ Back', `g:v:${giftId}`);
}

function buildDeleteConfirmKeyboard(giftId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text('⚠️ Confirm Delete', `g:delok:${giftId}`)
    .text('Cancel', `g:v:${giftId}`);
}

function getFieldPromptLabel(field: EditableGiftField, defaultCurrency: string): string {
  switch (field) {
    case 'title':
      return 'Send the new <b>title</b> for this gift (or /cancel):';
    case 'price':
      return `Send the new <b>price</b> (e.g. <code>450 ${escapeHtml(defaultCurrency)}</code>, <code>49.99 EUR</code>, <code>$25</code>; send <code>-</code> to clear, or /cancel):`;
    case 'notes':
      return 'Send the new <b>note</b> (send <code>-</code> to clear, or /cancel):';
    case 'url':
      return 'Send the new <b>link</b> (<code>https://...</code>; send <code>-</code> to clear, or /cancel):';
  }
}

async function refreshGroupCardByMessage(
  ctx: BotContext,
  chatId: number,
  messageId: number,
  gift: GiftWithMedia,
  editing = false,
): Promise<void> {
  const [users, settings] = await Promise.all([
    ctx.repos.settings.listUsers(),
    ctx.repos.settings.getGroupSettings(),
  ]);
  const defaultCurrency = settings?.default_currency ?? ctx.appConfig.defaultCurrency;
  const text = formatGiftCardHtml(gift, users, defaultCurrency);
  const replyMarkup = buildGroupDetailKeyboard(
    gift,
    requireBotUsername(ctx),
    editing,
  );

  try {
    await ctx.api.editMessageText(chatId, messageId, text, {
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
      link_preview_options: { is_disabled: true },
    });
  } catch (err) {
    if (!isMessageNotModifiedError(err)) {
      throw err;
    }
  }
}

async function handlePriorityShortcut(ctx: BotContext, priority: Priority): Promise<void> {
  const chat = ctx.chat;
  const msg = ctx.msg;
  if (!chat || !msg) {
    return;
  }

  const replied = msg.reply_to_message;
  if (!replied) {
    await ctx.reply(
      `Reply to a gift card with /p${priority} to set its priority to ${formatPriority(priority)}.`,
    );
    return;
  }

  const giftId = await ctx.repos.gifts.findGiftIdByMessage(chat.id, replied.message_id);
  if (giftId === null) {
    await ctx.reply('Could not find a gift linked to that message.');
    return;
  }

  const updated = await ctx.repos.gifts.updateGroupGift(giftId, { priority });
  if (!updated) {
    await ctx.reply('Gift not found.');
    return;
  }

  const isGroup = chat.id === ctx.activeGroupId;
  if (isGroup) {
    await tryDeleteMessage(ctx.api, chat.id, msg.message_id);
  }

  const botCard = await ctx.repos.gifts.findBotCardMessage(giftId, chat.id);
  if (botCard) {
    await refreshGroupCardByMessage(ctx, botCard.chat_id, botCard.message_id, updated, false);
  }

  if (isGroup) {
    const reactionTargetId = botCard ? botCard.message_id : replied.message_id;
    await trySetReaction(ctx.api, chat.id, reactionTargetId, '👍');
    return;
  }

  await ctx.reply(`✅ Priority updated to ${formatPriority(priority)}.`, {
    reply_parameters: { message_id: msg.message_id },
  });
}

export function registerBrowseHandlers(bot: Bot<BotContext>): void {
  // /list [mine|partner|shared]
  bot.command('list', async (ctx) => {
    const from = ctx.from;
    if (!from) {
      return;
    }

    const arg = (typeof ctx.match === 'string' ? ctx.match : '').trim().toLowerCase();
    let owner: ListOwnerFilter = 'all';

    if (arg === 'mine' || arg === 'my') {
      owner = from.id;
    } else if (arg === 'shared') {
      owner = 'shared';
    } else if (arg === 'partner') {
      const partner = await ctx.repos.settings.getPartner(from.id);
      const partnerId = partner?.user_id ?? getPartnerId(ctx, from.id);
      owner = partnerId ?? 'all';
    }

    const filter: ListFilterState = {
      owner,
      priority: null,
      sort: 'priority',
      page: 1,
    };

    const [result, users, settings] = await Promise.all([
      ctx.repos.gifts.listGroupGifts({
        owner: filter.owner,
        priority: filter.priority,
        status: 'active',
        sort: filter.sort,
        page: filter.page,
        pageSize: PAGE_SIZE,
      }),
      ctx.repos.settings.listUsers(),
      ctx.repos.settings.getGroupSettings(),
    ]);

    const defaultCurrency = settings?.default_currency ?? ctx.appConfig.defaultCurrency;
    const msg = buildGroupListMessage(
      result,
      filter,
      users,
      requireBotUsername(ctx),
      defaultCurrency,
    );

    if (ctx.chat.id === ctx.activeGroupId && ctx.msg !== undefined) {
      await tryDeleteMessage(ctx.api, ctx.chat.id, ctx.msg.message_id);
    }

    const sent = await ctx.reply(msg.text, {
      parse_mode: 'HTML',
      reply_markup: msg.reply_markup,
      link_preview_options: { is_disabled: true },
    });

    if (ctx.chat.id === ctx.activeGroupId) {
      await replaceGroupPanel(ctx, sent.message_id);
    }
  });

  // /cancel: clear active ForceReply edit session cleanly
  bot.command('cancel', async (ctx) => {
    const chat = ctx.chat;
    const from = ctx.from;
    if (!chat || !from) {
      return;
    }

    const key = editSessionKey(chat.id, from.id);
    const session = await ctx.repos.sessions.get<ForceReplyEditSession>(key);
    if (!session) {
      await ctx.reply('No active edit to cancel.');
      return;
    }

    await ctx.repos.sessions.delete(key);
    await tryDeleteMessage(ctx.api, session.chatId, session.promptMessageId);

    const isGroup = chat.id === ctx.activeGroupId;
    if (isGroup && ctx.msg !== undefined) {
      await tryDeleteMessage(ctx.api, chat.id, ctx.msg.message_id);
    }

    if (session.kind === 'gift_edit') {
      const gift = await ctx.repos.gifts.getGroupGiftById(session.giftId);
      if (gift) {
        await refreshGroupCardByMessage(
          ctx,
          session.cardChatId,
          session.cardMessageId,
          gift,
          false,
        );
      }
    }

    if (!isGroup) {
      await ctx.reply('Edit cancelled.');
    }
  });

  // Reply-to-bot-card priority shortcuts: /p1, /p2, /p3, /p4
  bot.command('p1', async (ctx) => handlePriorityShortcut(ctx, 1));
  bot.command('p2', async (ctx) => handlePriorityShortcut(ctx, 2));
  bot.command('p3', async (ctx) => handlePriorityShortcut(ctx, 3));
  bot.command('p4', async (ctx) => handlePriorityShortcut(ctx, 4));

  // Reply-to-bot-card price shortcut: /price <value>
  bot.command('price', async (ctx) => {
    const chat = ctx.chat;
    const msg = ctx.msg;
    if (!chat || !msg) {
      return;
    }

    const replied = msg.reply_to_message;
    if (!replied) {
      await ctx.reply(
        'Reply to a gift card with <code>/price 450 MDL</code> (or <code>/price -</code> to clear).',
        { parse_mode: 'HTML' },
      );
      return;
    }

    const rawArg = (typeof ctx.match === 'string' ? ctx.match : '').trim();
    if (rawArg.length === 0) {
      await ctx.reply(
        'Provide a price, e.g. <code>/price 450 MDL</code>, <code>/price $25</code>, or <code>/price -</code> to clear.',
        { parse_mode: 'HTML' },
      );
      return;
    }

    const giftId = await ctx.repos.gifts.findGiftIdByMessage(chat.id, replied.message_id);
    if (giftId === null) {
      await ctx.reply('Could not find a gift linked to that message.');
      return;
    }

    const settings = await ctx.repos.settings.getGroupSettings();
    const defaultCurrency = settings?.default_currency ?? ctx.appConfig.defaultCurrency;

    let patch: UpdateGroupGiftInput;
    let confirmation: string;

    if (rawArg === '-' || rawArg.toLowerCase() === 'clear') {
      patch = { priceMinor: null, currency: null };
      confirmation = '✅ Price cleared.';
    } else {
      const parsed = parsePriceInput(rawArg, defaultCurrency);
      if (!parsed) {
        await ctx.reply(
          `Could not parse price "${escapeHtml(rawArg)}". Try formats like <code>450</code>, <code>450 MDL</code>, <code>49.99 EUR</code>, or <code>$25</code>.`,
          { parse_mode: 'HTML' },
        );
        return;
      }
      patch = { priceMinor: parsed.priceMinor, currency: parsed.currency };
      confirmation = `✅ Price updated to ${formatPrice(parsed.priceMinor, parsed.currency, defaultCurrency)}.`;
    }

    const updated = await ctx.repos.gifts.updateGroupGift(giftId, patch);
    if (!updated) {
      await ctx.reply('Gift not found.');
      return;
    }

    const isGroup = chat.id === ctx.activeGroupId;
    if (isGroup) {
      await tryDeleteMessage(ctx.api, chat.id, msg.message_id);
    }

    const botCard = await ctx.repos.gifts.findBotCardMessage(giftId, chat.id);
    if (botCard) {
      await refreshGroupCardByMessage(ctx, botCard.chat_id, botCard.message_id, updated, false);
    }

    if (isGroup) {
      const reactionTargetId = botCard ? botCard.message_id : replied.message_id;
      await trySetReaction(ctx.api, chat.id, reactionTargetId, '👍');
      return;
    }

    await ctx.reply(confirmation, {
      reply_parameters: { message_id: msg.message_id },
    });
  });

  // Callback: paginated group list filter/sort/page (`l:...`)
  bot.callbackQuery(/^l:/, async (ctx) => {
    const data = ctx.callbackQuery.data;
    const filter = decodeListCallback(data);
    if (!filter) {
      await ctx.answerCallbackQuery({ text: 'Invalid list filter.', show_alert: true });
      return;
    }

    const [result, users, settings] = await Promise.all([
      ctx.repos.gifts.listGroupGifts({
        owner: filter.owner,
        priority: filter.priority,
        status: 'active',
        sort: filter.sort,
        page: filter.page,
        pageSize: PAGE_SIZE,
      }),
      ctx.repos.settings.listUsers(),
      ctx.repos.settings.getGroupSettings(),
    ]);

    const defaultCurrency = settings?.default_currency ?? ctx.appConfig.defaultCurrency;
    const msg = buildGroupListMessage(
      result,
      filter,
      users,
      requireBotUsername(ctx),
      defaultCurrency,
    );

    try {
      await ctx.editMessageText(msg.text, {
        parse_mode: 'HTML',
        reply_markup: msg.reply_markup,
        link_preview_options: { is_disabled: true },
      });
    } catch (err) {
      if (!isMessageNotModifiedError(err)) {
        throw err;
      }
    }

    await ctx.answerCallbackQuery();
  });

  // Callback: view item detail (`g:v:<id>`)
  bot.callbackQuery(/^g:v:([1-9]\d*)$/, async (ctx) => {
    const giftId = Number(ctx.match[1]);
    if (!Number.isSafeInteger(giftId)) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    const gift = await ctx.repos.gifts.getGroupGiftById(giftId);
    if (!gift) {
      await ctx.answerCallbackQuery({ text: 'Gift not found.', show_alert: true });
      return;
    }

    const [users, settings] = await Promise.all([
      ctx.repos.settings.listUsers(),
      ctx.repos.settings.getGroupSettings(),
    ]);
    const defaultCurrency = settings?.default_currency ?? ctx.appConfig.defaultCurrency;

    try {
      await ctx.editMessageText(formatGiftCardHtml(gift, users, defaultCurrency), {
        parse_mode: 'HTML',
        reply_markup: buildGroupDetailKeyboard(gift, requireBotUsername(ctx)),
        link_preview_options: { is_disabled: true },
      });
    } catch (err) {
      if (!isMessageNotModifiedError(err)) {
        throw err;
      }
    }

    const cardChatId = ctx.chat?.id;
    const cardMsgId = ctx.callbackQuery.message?.message_id;
    if (cardChatId !== undefined && cardMsgId !== undefined) {
      await ctx.repos.gifts.recordGiftMessage(cardChatId, cardMsgId, gift.id, 'bot_card');
    }

    await ctx.answerCallbackQuery();
  });

  // Callback: priority menu (`g:pm:<id>`)
  bot.callbackQuery(/^g:pm:([1-9]\d*)$/, async (ctx) => {
    const giftId = Number(ctx.match[1]);
    if (!Number.isSafeInteger(giftId)) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    const gift = await ctx.repos.gifts.getGroupGiftById(giftId);
    if (!gift) {
      await ctx.answerCallbackQuery({ text: 'Gift not found.', show_alert: true });
      return;
    }

    const [users, settings] = await Promise.all([
      ctx.repos.settings.listUsers(),
      ctx.repos.settings.getGroupSettings(),
    ]);
    const defaultCurrency = settings?.default_currency ?? ctx.appConfig.defaultCurrency;

    try {
      await ctx.editMessageText(
        `${formatGiftCardHtml(gift, users, defaultCurrency)}\n\n<i>Choose a priority:</i>`,
        {
          parse_mode: 'HTML',
          reply_markup: buildPriorityMenuKeyboard(gift.id, gift.priority),
          link_preview_options: { is_disabled: true },
        },
      );
    } catch (err) {
      if (!isMessageNotModifiedError(err)) {
        throw err;
      }
    }

    await ctx.answerCallbackQuery();
  });

  // Callback: set priority (`g:sp:<id>:<1..4>`)
  bot.callbackQuery(/^g:sp:([1-9]\d*):([1-4])$/, async (ctx) => {
    const giftId = Number(ctx.match[1]);
    const priority = Number(ctx.match[2]) as Priority;
    if (!Number.isSafeInteger(giftId)) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    const updated = await ctx.repos.gifts.updateGroupGift(giftId, { priority });
    if (!updated) {
      await ctx.answerCallbackQuery({ text: 'Gift not found.', show_alert: true });
      return;
    }

    const [users, settings] = await Promise.all([
      ctx.repos.settings.listUsers(),
      ctx.repos.settings.getGroupSettings(),
    ]);
    const defaultCurrency = settings?.default_currency ?? ctx.appConfig.defaultCurrency;

    try {
      await ctx.editMessageText(formatGiftCardHtml(updated, users, defaultCurrency), {
        parse_mode: 'HTML',
        reply_markup: buildGroupDetailKeyboard(updated, requireBotUsername(ctx)),
        link_preview_options: { is_disabled: true },
      });
    } catch (err) {
      if (!isMessageNotModifiedError(err)) {
        throw err;
      }
    }

    await ctx.answerCallbackQuery({ text: `Priority set to ${formatPriority(priority)}` });
  });

  // Callback: open edit menu (`g:e:<id>`)
  bot.callbackQuery(/^g:e:([1-9]\d*)$/, async (ctx) => {
    const giftId = Number(ctx.match[1]);
    if (!Number.isSafeInteger(giftId)) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    const gift = await ctx.repos.gifts.getGroupGiftById(giftId);
    if (!gift) {
      await ctx.answerCallbackQuery({ text: 'Gift not found.', show_alert: true });
      return;
    }

    const [users, settings] = await Promise.all([
      ctx.repos.settings.listUsers(),
      ctx.repos.settings.getGroupSettings(),
    ]);
    const defaultCurrency = settings?.default_currency ?? ctx.appConfig.defaultCurrency;

    try {
      await ctx.editMessageText(
        `${formatGiftCardHtml(gift, users, defaultCurrency)}\n\n<i>Select a field to edit:</i>`,
        {
          parse_mode: 'HTML',
          reply_markup: buildEditMenuKeyboard(gift.id),
          link_preview_options: { is_disabled: true },
        },
      );
    } catch (err) {
      if (!isMessageNotModifiedError(err)) {
        throw err;
      }
    }

    await ctx.answerCallbackQuery();
  });

  // Callback: 1-tap owner cycle inside edit menu (`g:eo:<id>`)
  bot.callbackQuery(/^g:eo:([1-9]\d*)$/, async (ctx) => {
    const from = ctx.from;
    if (!from) {
      return;
    }

    const giftId = Number(ctx.match[1]);
    if (!Number.isSafeInteger(giftId)) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    const gift = await ctx.repos.gifts.getGroupGiftById(giftId);
    if (!gift) {
      await ctx.answerCallbackQuery({ text: 'Gift not found.', show_alert: true });
      return;
    }

    const partner = await ctx.repos.settings.getPartner(from.id);

    let patch: UpdateGroupGiftInput;
    if (gift.owner_type === 'shared') {
      patch = { ownerType: 'user', ownerUserId: from.id };
    } else if (gift.owner_user_id === from.id && partner !== null) {
      patch = { ownerType: 'user', ownerUserId: partner.user_id };
    } else {
      patch = { ownerType: 'shared', ownerUserId: null };
    }

    const updated = await ctx.repos.gifts.updateGroupGift(giftId, patch);
    if (!updated) {
      await ctx.answerCallbackQuery({ text: 'Gift not found.', show_alert: true });
      return;
    }

    const [users, settings] = await Promise.all([
      ctx.repos.settings.listUsers(),
      ctx.repos.settings.getGroupSettings(),
    ]);
    const defaultCurrency = settings?.default_currency ?? ctx.appConfig.defaultCurrency;

    try {
      await ctx.editMessageText(
        `${formatGiftCardHtml(updated, users, defaultCurrency)}\n\n<i>Select a field to edit:</i>`,
        {
          parse_mode: 'HTML',
          reply_markup: buildEditMenuKeyboard(updated.id),
          link_preview_options: { is_disabled: true },
        },
      );
    } catch (err) {
      if (!isMessageNotModifiedError(err)) {
        throw err;
      }
    }

    await ctx.answerCallbackQuery({ text: 'Owner updated' });
  });

  // Callback: start ForceReply edit for text field (`g:ef:<id>:<field>`)
  bot.callbackQuery(/^g:ef:([1-9]\d*):(title|price|notes|url)$/, async (ctx) => {
    const chat = ctx.chat;
    const from = ctx.from;
    const cardMsgId = ctx.callbackQuery.message?.message_id;
    if (!chat || !from || cardMsgId === undefined) {
      return;
    }

    const giftId = Number(ctx.match[1]);
    const field = ctx.match[2] as EditableGiftField;
    if (!Number.isSafeInteger(giftId)) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    const gift = await ctx.repos.gifts.getGroupGiftById(giftId);
    if (!gift) {
      await ctx.answerCallbackQuery({ text: 'Gift not found.', show_alert: true });
      return;
    }

    const settings = await ctx.repos.settings.getGroupSettings();
    const defaultCurrency = settings?.default_currency ?? ctx.appConfig.defaultCurrency;

    const userName = [from.first_name, from.last_name].filter(Boolean).join(' ') || from.username || 'You';
    const mention = `<a href="tg://user?id=${from.id}">${escapeHtml(userName)}</a>`;
    const promptText = `${mention}, editing <b>${escapeHtml(gift.title)}</b>\n${getFieldPromptLabel(field, defaultCurrency)}`;

    const promptMsg = await ctx.reply(promptText, {
      parse_mode: 'HTML',
      reply_markup: {
        force_reply: true,
        selective: true,
        input_field_placeholder: 'Type new value or /cancel',
      },
    });

    const session: ForceReplyEditSession = {
      kind: 'gift_edit',
      chatId: chat.id,
      userId: from.id,
      giftId: gift.id,
      field,
      promptMessageId: promptMsg.message_id,
      cardChatId: chat.id,
      cardMessageId: cardMsgId,
    };

    await ctx.repos.sessions.set(
      editSessionKey(chat.id, from.id),
      session,
      EDIT_SESSION_TTL_SECONDS,
    );

    await refreshGroupCardByMessage(ctx, chat.id, cardMsgId, gift, true);
    await ctx.answerCallbackQuery();
  });

  // Callback: cancel edit (`g:ec:<id>`)
  bot.callbackQuery(/^g:ec:([1-9]\d*)$/, async (ctx) => {
    const chat = ctx.chat;
    const from = ctx.from;
    const cardMsgId = ctx.callbackQuery.message?.message_id;
    if (!chat || !from) {
      return;
    }

    const giftId = Number(ctx.match[1]);
    if (!Number.isSafeInteger(giftId)) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    const key = editSessionKey(chat.id, from.id);
    const session = await ctx.repos.sessions.get<ForceReplyEditSession>(key);
    await ctx.repos.sessions.delete(key);
    if (session !== null) {
      await tryDeleteMessage(ctx.api, session.chatId, session.promptMessageId);
    }

    const gift = await ctx.repos.gifts.getGroupGiftById(giftId);
    if (gift && cardMsgId !== undefined) {
      await refreshGroupCardByMessage(ctx, chat.id, cardMsgId, gift, false);
    }

    await ctx.answerCallbackQuery({ text: 'Edit cancelled' });
  });

  // Callback: delete step 1 (`g:del:<id>`)
  bot.callbackQuery(/^g:del:([1-9]\d*)$/, async (ctx) => {
    const giftId = Number(ctx.match[1]);
    if (!Number.isSafeInteger(giftId)) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    const gift = await ctx.repos.gifts.getGroupGiftById(giftId);
    if (!gift) {
      await ctx.answerCallbackQuery({ text: 'Gift not found.', show_alert: true });
      return;
    }

    try {
      await ctx.editMessageText(
        `⚠️ Delete <b>${escapeHtml(gift.title)}</b>?\n\nThis removes the gift permanently.`,
        {
          parse_mode: 'HTML',
          reply_markup: buildDeleteConfirmKeyboard(gift.id),
        },
      );
    } catch (err) {
      if (!isMessageNotModifiedError(err)) {
        throw err;
      }
    }

    await ctx.answerCallbackQuery();
  });

  // Callback: delete step 2 confirm (`g:delok:<id>`)
  bot.callbackQuery(/^g:delok:([1-9]\d*)$/, async (ctx) => {
    const giftId = Number(ctx.match[1]);
    if (!Number.isSafeInteger(giftId)) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    await ctx.repos.gifts.deleteGroupGift(giftId);

    try {
      await ctx.editMessageText('🗑️ Gift deleted.', { reply_markup: undefined });
    } catch (err) {
      if (!isMessageNotModifiedError(err)) {
        throw err;
      }
    }

    await ctx.answerCallbackQuery({ text: 'Gift deleted' });
  });

  // ForceReply text listener for active `gift_edit` sessions
  bot.on('message:text', async (ctx, next) => {
    const chat = ctx.chat;
    const from = ctx.from;
    const msg = ctx.msg;
    if (!chat || !from || !msg) {
      return next();
    }

    const replyToId = msg.reply_to_message?.message_id;
    if (replyToId === undefined) {
      return next();
    }

    const key = editSessionKey(chat.id, from.id);
    const session = await ctx.repos.sessions.get<ForceReplyEditSession>(key);
    if (
      !session ||
      session.kind !== 'gift_edit' ||
      session.promptMessageId !== replyToId
    ) {
      return next();
    }

    const raw = msg.text.trim();
    if (raw.startsWith('/')) {
      return next();
    }
    const settings = await ctx.repos.settings.getGroupSettings();
    const defaultCurrency = settings?.default_currency ?? ctx.appConfig.defaultCurrency;

    let patch: UpdateGroupGiftInput;
    let confirmationText: string;

    if (session.field === 'title') {
      if (raw.length === 0) {
        await ctx.reply('Title cannot be empty. Reply with a non-empty title or send /cancel.');
        return;
      }
      patch = { title: raw.slice(0, 200) };
      confirmationText = '✅ Title updated.';
    } else if (session.field === 'price') {
      if (raw === '-' || raw.toLowerCase() === 'clear') {
        patch = { priceMinor: null, currency: null };
        confirmationText = '✅ Price cleared.';
      } else {
        const parsed = parsePriceInput(raw, defaultCurrency);
        if (!parsed) {
          await ctx.reply(
            `Could not parse price. Try <code>450 ${escapeHtml(defaultCurrency)}</code>, <code>49.99 EUR</code>, <code>$25</code>, or <code>-</code> to clear (or /cancel).`,
            { parse_mode: 'HTML' },
          );
          return;
        }
        patch = { priceMinor: parsed.priceMinor, currency: parsed.currency };
        confirmationText = `✅ Price updated to ${formatPrice(parsed.priceMinor, parsed.currency, defaultCurrency)}.`;
      }
    } else if (session.field === 'notes') {
      if (raw === '-' || raw.toLowerCase() === 'clear') {
        patch = { notes: null };
        confirmationText = '✅ Note cleared.';
      } else {
        patch = { notes: raw };
        confirmationText = '✅ Note updated.';
      }
    } else if (session.field === 'url') {
      if (raw === '-' || raw.toLowerCase() === 'clear') {
        patch = { url: null, normalizedUrl: null };
        confirmationText = '✅ Link cleared.';
      } else {
        const extracted = extractFirstUrl(raw);
        const normalized = extracted ? normalizeUrl(extracted) : null;
        if (!extracted || !normalized) {
          await ctx.reply(
            'Please send a valid <code>http://</code> or <code>https://</code> link, <code>-</code> to clear, or /cancel.',
            { parse_mode: 'HTML' },
          );
          return;
        }
        patch = { url: extracted, normalizedUrl: normalized };
        confirmationText = '✅ Link updated.';
      }
    } else {
      return next();
    }

    const updated = await ctx.repos.gifts.updateGroupGift(session.giftId, patch);
    await ctx.repos.sessions.delete(key);
    await tryDeleteMessage(ctx.api, session.chatId, session.promptMessageId);

    const isGroup = chat.id === ctx.activeGroupId;
    if (isGroup) {
      await tryDeleteMessage(ctx.api, chat.id, msg.message_id);
    }

    if (!updated) {
      if (!isGroup) {
        await ctx.reply('Gift no longer exists.');
      }
      return;
    }

    await refreshGroupCardByMessage(
      ctx,
      session.cardChatId,
      session.cardMessageId,
      updated,
      false,
    );

    if (!isGroup) {
      await ctx.reply(confirmationText, {
        reply_parameters: { message_id: msg.message_id },
      });
    }
  });
}
