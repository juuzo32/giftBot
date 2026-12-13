import { GrammyError, InlineKeyboard, type Bot } from 'grammy';
import type {
  BotContext,
  ClaimMutationFailureReason,
  DmGiftView,
  ForceReplyEditSession,
  Priority,
  ShopFilterState,
  UserRow,
} from '../../types.ts';
import {
  buildDmDetailKeyboard,
  buildDmShopMessage,
  decodeShopCallback,
  encodeShopCallback,
  escapeHtml,
  formatDmGiftCardHtml,
} from '../format.ts';

const SHOP_PAGE_SIZE = 5;
const EDIT_SESSION_TTL_SECONDS = 600;
const SECRET_NOTE_PREVIEW_MAX_CHARS = 80;

const DEFAULT_SHOP_FILTER: ShopFilterState = {
  owner: 'all',
  priority: null,
  sort: 'priority',
  page: 1,
};

function editSessionKey(chatId: number, userId: number): string {
  return `edit:${chatId}:${userId}`;
}

function parsePositiveIntId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    return null;
  }
  return value;
}

function isMessageNotModifiedError(err: unknown): boolean {
  return (
    err instanceof GrammyError &&
    err.error_code === 400 &&
    err.description.toLowerCase().includes('message is not modified')
  );
}

function isMessageNotFoundError(err: unknown): boolean {
  return (
    err instanceof GrammyError &&
    err.error_code === 400 &&
    err.description.toLowerCase().includes('message to edit not found')
  );
}

function openSecretShopUrlKeyboard(botUsername: string): InlineKeyboard {
  return new InlineKeyboard().url(
    '🔒 Open Secret Shop in DM',
    `https://t.me/${botUsername}?start=shop`,
  );
}

function backToShopKeyboard(): InlineKeyboard {
  return new InlineKeyboard().text(
    '◀️ Back to Shop',
    encodeShopCallback(DEFAULT_SHOP_FILTER),
  );
}

function formatClaimFailureAlert(reason: ClaimMutationFailureReason): string {
  switch (reason) {
    case 'already_claimed_by_other':
      return '⚠️ Already claimed by your partner.';
    case 'not_active':
      return 'ℹ️ This gift is no longer active.';
    case 'not_found_or_forbidden':
      return '🚫 Gift not found or forbidden (you cannot claim your own wishlist item).';
  }
}

function priorityBadge(priority: Priority): string {
  switch (priority) {
    case 1:
      return '🔥 P1';
    case 2:
      return '⭐ P2';
    case 3:
      return '💡 P3';
    case 4:
      return '🧊 P4';
  }
}

function formatClaimedPrice(
  priceMinor: number | null,
  currency: string | null,
  defaultCurrency: string,
): string | null {
  if (priceMinor === null) {
    return null;
  }
  const code = currency ?? defaultCurrency;
  const amount =
    priceMinor % 100 === 0 ? String(priceMinor / 100) : (priceMinor / 100).toFixed(2);
  return `${amount} ${code}`;
}

function formatClaimedOwner(gift: DmGiftView, users: ReadonlyArray<UserRow>): string {
  if (gift.owner_type === 'shared') {
    return '💑 Shared';
  }
  const owner = users.find((u) => u.user_id === gift.owner_user_id);
  return owner ? `🎁 For ${owner.display_name}` : '🎁 Partner';
}

function truncateNotePreview(note: string): string {
  const singleLine = note.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= SECRET_NOTE_PREVIEW_MAX_CHARS) {
    return singleLine;
  }
  return `${singleLine.slice(0, SECRET_NOTE_PREVIEW_MAX_CHARS - 1)}…`;
}

function buildClaimedListMessage(
  items: ReadonlyArray<DmGiftView>,
  users: ReadonlyArray<UserRow>,
  defaultCurrency: string,
): { text: string; reply_markup: InlineKeyboard } {
  const keyboard = new InlineKeyboard();
  if (items.length === 0) {
    keyboard.text('🛍️ Open Secret Shop', encodeShopCallback(DEFAULT_SHOP_FILTER));
    return {
      text:
        '<b>🔒 Your Claimed Gifts</b>\n\n' +
        "You haven't claimed any active gifts yet.\n" +
        'Use /shop to browse partner and shared wishlists privately.',
      reply_markup: keyboard,
    };
  }

  const lines: string[] = ['<b>🔒 Your Claimed Gifts</b>', ''];
  items.forEach((gift, index) => {
    const num = index + 1;
    const statusLabel = gift.claim?.state === 'purchased' ? '🛍️ Purchased' : '👀 Claimed';
    const priceText = formatClaimedPrice(gift.price_minor, gift.currency, defaultCurrency);
    const ownerText = formatClaimedOwner(gift, users);
    const metaParts = [priorityBadge(gift.priority), ownerText];
    if (priceText !== null) {
      metaParts.push(priceText);
    }

    lines.push(
      `<b>${num}. ${escapeHtml(gift.title)}</b>\n` +
        `   ${statusLabel} · ${escapeHtml(metaParts.join(' · '))}`,
    );

    if (gift.claim?.secret_note) {
      lines.push(`   📝 <i>${escapeHtml(truncateNotePreview(gift.claim.secret_note))}</i>`);
    }

    keyboard.text(`${num}`, `s:v:${gift.id}`);
    if (num % 5 === 0 && num < items.length) {
      keyboard.row();
    }
  });

  keyboard.row().text('🛍️ Secret Shop', encodeShopCallback(DEFAULT_SHOP_FILTER));
  return { text: lines.join('\n'), reply_markup: keyboard };
}

async function resolveDefaultCurrency(ctx: BotContext): Promise<string> {
  const settings = await ctx.repos.settings.getGroupSettings();
  return settings?.default_currency ?? ctx.appConfig.defaultCurrency;
}

async function editCardTextSafe(
  ctx: BotContext,
  text: string,
  replyMarkup: InlineKeyboard,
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

async function handleGroupSecretCommandAttempt(ctx: BotContext): Promise<void> {
  const botUsername = ctx.appConfig.botInfo.username;
  if (!botUsername) {
    throw new Error('Missing botInfo.username in AppConfig');
  }
  const keyboard = openSecretShopUrlKeyboard(botUsername);
  try {
    await ctx.deleteMessage();
  } catch (err) {
    console.error('[giftbot] Failed to delete group secret command message:', err);
    await ctx.reply(
      '⚠️ Secret commands only work in private DM. Please delete your message above manually (or grant me Delete Messages permission so I can remove it automatically).',
      { reply_markup: keyboard },
    );
    return;
  }

  await ctx.reply('🔒 Secret gift actions only work in private DM.', {
    reply_markup: keyboard,
  });
}

async function ensurePrivateCallback(ctx: BotContext): Promise<number | null> {
  if (ctx.chat?.type !== 'private' || ctx.from === undefined) {
    await ctx.answerCallbackQuery({
      text: '🔒 Secret gift actions only work in private DM.',
      show_alert: true,
    });
    return null;
  }
  return ctx.from.id;
}

async function clearSecretEditSessionIfMatchesGift(
  ctx: BotContext,
  chatId: number,
  userId: number,
  giftId: number,
): Promise<void> {
  const key = editSessionKey(chatId, userId);
  const existing = await ctx.repos.sessions.get<ForceReplyEditSession>(key);
  if (existing && existing.kind === 'secret_note' && existing.giftId === giftId) {
    await ctx.repos.sessions.delete(key);
  }
}

export function registerSecretHandlers(bot: Bot<BotContext>): void {
  // -------------------------------------------------------------------------
  // Secret Commands (with Group Spoiler Safety Guardrail)
  // -------------------------------------------------------------------------

  bot.command('shop', async (ctx) => {
    if (ctx.chat.type !== 'private') {
      await handleGroupSecretCommandAttempt(ctx);
      return;
    }
    const userId = ctx.from?.id;
    if (userId === undefined) {
      return;
    }

    const [result, users, defaultCurrency] = await Promise.all([
      ctx.repos.claims.listShoppableGifts(userId, {
        ...DEFAULT_SHOP_FILTER,
        pageSize: SHOP_PAGE_SIZE,
      }),
      ctx.repos.settings.listUsers(),
      resolveDefaultCurrency(ctx),
    ]);

    const msg = buildDmShopMessage(result, DEFAULT_SHOP_FILTER, users, defaultCurrency);
    await ctx.reply(msg.text, {
      parse_mode: 'HTML',
      reply_markup: msg.reply_markup,
      link_preview_options: { is_disabled: true },
    });
  });

  bot.command('claimed', async (ctx) => {
    if (ctx.chat.type !== 'private') {
      await handleGroupSecretCommandAttempt(ctx);
      return;
    }
    const userId = ctx.from?.id;
    if (userId === undefined) {
      return;
    }

    const [items, users, defaultCurrency] = await Promise.all([
      ctx.repos.claims.listClaimedByUser(userId),
      ctx.repos.settings.listUsers(),
      resolveDefaultCurrency(ctx),
    ]);

    const msg = buildClaimedListMessage(items, users, defaultCurrency);
    await ctx.reply(msg.text, {
      parse_mode: 'HTML',
      reply_markup: msg.reply_markup,
      link_preview_options: { is_disabled: true },
    });
  });

  bot.command('secret', async (ctx) => {
    if (ctx.chat.type !== 'private') {
      await handleGroupSecretCommandAttempt(ctx);
      return;
    }

    await ctx.reply(
      '🤫 DM-only secret surprise ideas arrive in Phase 2.\n\n' +
        'For secret claiming, purchase tracking, and private buyer notes today, open /shop.',
      {
        reply_markup: new InlineKeyboard().text(
          '🛍️ Open Secret Shop',
          encodeShopCallback(DEFAULT_SHOP_FILTER),
        ),
      },
    );
  });

  // Intercept /cancel in DM when a secret_note ForceReply session is active;
  // otherwise pass through to browse.ts so group/gift_edit /cancel works normally.
  bot.command('cancel', async (ctx, next) => {
    if (ctx.chat.type !== 'private' || ctx.from === undefined) {
      await next();
      return;
    }

    const key = editSessionKey(ctx.chat.id, ctx.from.id);
    const session = await ctx.repos.sessions.get<ForceReplyEditSession>(key);
    if (!session || session.kind !== 'secret_note') {
      await next();
      return;
    }

    await ctx.repos.sessions.delete(key);

    const [gift, users, defaultCurrency] = await Promise.all([
      ctx.repos.claims.getDmGiftById(ctx.from.id, session.giftId),
      ctx.repos.settings.listUsers(),
      resolveDefaultCurrency(ctx),
    ]);

    if (gift !== null) {
      const html = formatDmGiftCardHtml(gift, users, ctx.from.id, defaultCurrency);
      const keyboard = buildDmDetailKeyboard(gift, ctx.from.id, false);
      try {
        await ctx.api.editMessageText(session.cardChatId, session.cardMessageId, html, {
          parse_mode: 'HTML',
          reply_markup: keyboard,
          link_preview_options: { is_disabled: true },
        });
      } catch (err) {
        if (!isMessageNotModifiedError(err) && !isMessageNotFoundError(err)) {
          throw err;
        }
      }
    }

    await ctx.reply('✖️ Secret note edit cancelled.');
  });

  // -------------------------------------------------------------------------
  // DM-Only Secret Shop Callbacks
  // -------------------------------------------------------------------------

  // Shop list filtering & pagination: s:l:...
  bot.callbackQuery(/^s:l:/, async (ctx) => {
    const userId = await ensurePrivateCallback(ctx);
    if (userId === null) {
      return;
    }

    const filter = decodeShopCallback(ctx.callbackQuery.data);
    if (filter === null) {
      await ctx.answerCallbackQuery({
        text: 'Invalid shop filter state.',
        show_alert: true,
      });
      return;
    }

    const [result, users, defaultCurrency] = await Promise.all([
      ctx.repos.claims.listShoppableGifts(userId, {
        owner: filter.owner,
        priority: filter.priority,
        sort: filter.sort,
        page: filter.page,
        pageSize: SHOP_PAGE_SIZE,
      }),
      ctx.repos.settings.listUsers(),
      resolveDefaultCurrency(ctx),
    ]);

    const msg = buildDmShopMessage(result, filter, users, defaultCurrency);
    await editCardTextSafe(ctx, msg.text, msg.reply_markup);
    await ctx.answerCallbackQuery();
  });

  // Open DM detail card: s:v:<id>
  bot.callbackQuery(/^s:v:(\d+)$/, async (ctx) => {
    const userId = await ensurePrivateCallback(ctx);
    if (userId === null) {
      return;
    }

    const giftId = parsePositiveIntId(ctx.match[1]);
    if (giftId === null) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    const [gift, users, defaultCurrency] = await Promise.all([
      ctx.repos.claims.getDmGiftById(userId, giftId),
      ctx.repos.settings.listUsers(),
      resolveDefaultCurrency(ctx),
    ]);

    if (gift === null) {
      await ctx.answerCallbackQuery({
        text: '🚫 Gift not found or unavailable in Secret Shop.',
        show_alert: true,
      });
      return;
    }

    const html = formatDmGiftCardHtml(gift, users, userId, defaultCurrency);
    const keyboard = buildDmDetailKeyboard(gift, userId, false);
    await editCardTextSafe(ctx, html, keyboard);
    await ctx.answerCallbackQuery();
  });

  // Claim gift: s:c:<id>
  bot.callbackQuery(/^s:c:(\d+)$/, async (ctx) => {
    const userId = await ensurePrivateCallback(ctx);
    if (userId === null) {
      return;
    }

    const giftId = parsePositiveIntId(ctx.match[1]);
    if (giftId === null) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    const result = await ctx.repos.claims.claimGift(userId, giftId);
    if (!result.ok) {
      await ctx.answerCallbackQuery({
        text: formatClaimFailureAlert(result.reason),
        show_alert: true,
      });
      return;
    }

    const [users, defaultCurrency] = await Promise.all([
      ctx.repos.settings.listUsers(),
      resolveDefaultCurrency(ctx),
    ]);

    const html = formatDmGiftCardHtml(result.gift, users, userId, defaultCurrency);
    const keyboard = buildDmDetailKeyboard(result.gift, userId, false);
    await editCardTextSafe(ctx, html, keyboard);
    await ctx.answerCallbackQuery({ text: '👀 Gift claimed!' });
  });

  // Mark purchased: s:p:<id>
  bot.callbackQuery(/^s:p:(\d+)$/, async (ctx) => {
    const userId = await ensurePrivateCallback(ctx);
    if (userId === null) {
      return;
    }

    const giftId = parsePositiveIntId(ctx.match[1]);
    if (giftId === null) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    const result = await ctx.repos.claims.markPurchased(userId, giftId);
    if (!result.ok) {
      await ctx.answerCallbackQuery({
        text: formatClaimFailureAlert(result.reason),
        show_alert: true,
      });
      return;
    }

    const [users, defaultCurrency] = await Promise.all([
      ctx.repos.settings.listUsers(),
      resolveDefaultCurrency(ctx),
    ]);

    const html = formatDmGiftCardHtml(result.gift, users, userId, defaultCurrency);
    const keyboard = buildDmDetailKeyboard(result.gift, userId, false);
    await editCardTextSafe(ctx, html, keyboard);
    await ctx.answerCallbackQuery({ text: '🛍️ Marked as purchased!' });
  });

  // Release claim: s:r:<id>
  bot.callbackQuery(/^s:r:(\d+)$/, async (ctx) => {
    const userId = await ensurePrivateCallback(ctx);
    if (userId === null) {
      return;
    }

    const giftId = parsePositiveIntId(ctx.match[1]);
    if (giftId === null) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    const released = await ctx.repos.claims.releaseClaim(userId, giftId);
    const [gift, users, defaultCurrency] = await Promise.all([
      ctx.repos.claims.getDmGiftById(userId, giftId),
      ctx.repos.settings.listUsers(),
      resolveDefaultCurrency(ctx),
    ]);

    if (!released) {
      if (gift === null) {
        await ctx.answerCallbackQuery({
          text: formatClaimFailureAlert('not_found_or_forbidden'),
          show_alert: true,
        });
        return;
      }
      if (gift.status !== 'active') {
        await ctx.answerCallbackQuery({
          text: formatClaimFailureAlert('not_active'),
          show_alert: true,
        });
        return;
      }
      if (gift.claim !== null && gift.claim.claimed_by_user_id !== userId) {
        await ctx.answerCallbackQuery({
          text: formatClaimFailureAlert('already_claimed_by_other'),
          show_alert: true,
        });
        return;
      }
      const html = formatDmGiftCardHtml(gift, users, userId, defaultCurrency);
      const keyboard = buildDmDetailKeyboard(gift, userId, false);
      await editCardTextSafe(ctx, html, keyboard);
      await ctx.answerCallbackQuery({ text: 'This gift is not currently claimed.' });
      return;
    }

    if (ctx.chat) {
      await clearSecretEditSessionIfMatchesGift(ctx, ctx.chat.id, userId, giftId);
    }

    if (gift !== null) {
      const html = formatDmGiftCardHtml(gift, users, userId, defaultCurrency);
      const keyboard = buildDmDetailKeyboard(gift, userId, false);
      await editCardTextSafe(ctx, html, keyboard);
    }
    await ctx.answerCallbackQuery({ text: '↩️ Claim released.' });
  });

  // Mark given (step 1: 2-step confirmation): s:g:<id>
  bot.callbackQuery(/^s:g:(\d+)$/, async (ctx) => {
    const userId = await ensurePrivateCallback(ctx);
    if (userId === null) {
      return;
    }

    const giftId = parsePositiveIntId(ctx.match[1]);
    if (giftId === null) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    const [gift, users, defaultCurrency] = await Promise.all([
      ctx.repos.claims.getDmGiftById(userId, giftId),
      ctx.repos.settings.listUsers(),
      resolveDefaultCurrency(ctx),
    ]);

    if (gift === null) {
      await ctx.answerCallbackQuery({
        text: formatClaimFailureAlert('not_found_or_forbidden'),
        show_alert: true,
      });
      return;
    }

    if (gift.status !== 'active') {
      await ctx.answerCallbackQuery({
        text: formatClaimFailureAlert('not_active'),
        show_alert: true,
      });
      return;
    }

    const cardHtml = formatDmGiftCardHtml(gift, users, userId, defaultCurrency);
    const confirmText =
      `${cardHtml}\n\n` +
      '<b>Confirm marking this gift as given?</b>\n' +
      'It will be moved to gifted history. Your private buyer note will not be copied.';
    const confirmKeyboard = new InlineKeyboard()
      .text('🎁 Confirm Given', `s:gok:${giftId}`)
      .text('Cancel', `s:v:${giftId}`);

    await editCardTextSafe(ctx, confirmText, confirmKeyboard);
    await ctx.answerCallbackQuery();
  });

  // Mark given (step 2: execute without copying secret_note): s:gok:<id>
  bot.callbackQuery(/^s:gok:(\d+)$/, async (ctx) => {
    const userId = await ensurePrivateCallback(ctx);
    if (userId === null) {
      return;
    }

    const giftId = parsePositiveIntId(ctx.match[1]);
    if (giftId === null) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    // Explicitly pass null for reactionNote; NEVER copy secret_note.
    const givenGift = await ctx.repos.claims.markGiven(userId, giftId, null);
    if (givenGift === null) {
      const existing = await ctx.repos.claims.getDmGiftById(userId, giftId);
      const reason: ClaimMutationFailureReason =
        existing !== null && existing.status !== 'active'
          ? 'not_active'
          : 'not_found_or_forbidden';
      await ctx.answerCallbackQuery({
        text: formatClaimFailureAlert(reason),
        show_alert: true,
      });
      return;
    }

    if (ctx.chat) {
      await clearSecretEditSessionIfMatchesGift(ctx, ctx.chat.id, userId, giftId);
    }

    await editCardTextSafe(
      ctx,
      `🎁 Marked as given and moved to history!\n\n<b>${escapeHtml(givenGift.title)}</b>`,
      backToShopKeyboard(),
    );
    await ctx.answerCallbackQuery({ text: '🎁 Marked as given!' });
  });

  // Start secret note ForceReply edit session: s:n:<id>
  bot.callbackQuery(/^s:n:(\d+)$/, async (ctx) => {
    const userId = await ensurePrivateCallback(ctx);
    if (userId === null || ctx.chat === undefined) {
      return;
    }

    const giftId = parsePositiveIntId(ctx.match[1]);
    if (giftId === null) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    const [gift, users, defaultCurrency] = await Promise.all([
      ctx.repos.claims.getDmGiftById(userId, giftId),
      ctx.repos.settings.listUsers(),
      resolveDefaultCurrency(ctx),
    ]);

    if (gift === null) {
      await ctx.answerCallbackQuery({
        text: formatClaimFailureAlert('not_found_or_forbidden'),
        show_alert: true,
      });
      return;
    }

    if (gift.status !== 'active') {
      await ctx.answerCallbackQuery({
        text: formatClaimFailureAlert('not_active'),
        show_alert: true,
      });
      return;
    }

    if (gift.claim === null) {
      await ctx.answerCallbackQuery({
        text: 'Claim this gift first before adding a secret note.',
        show_alert: true,
      });
      return;
    }

    if (gift.claim.claimed_by_user_id !== userId) {
      await ctx.answerCallbackQuery({
        text: formatClaimFailureAlert('already_claimed_by_other'),
        show_alert: true,
      });
      return;
    }

    const chatId = ctx.chat.id;
    const cardMessageId = ctx.callbackQuery.message?.message_id;
    if (cardMessageId === undefined) {
      await ctx.answerCallbackQuery({
        text: 'Unable to locate the gift card message.',
        show_alert: true,
      });
      return;
    }

    const promptMsg = await ctx.reply(
      `📝 Reply to this message with your private buyer note for <b>${escapeHtml(gift.title)}</b>.\n` +
        "Send <code>-</code> to clear it, or /cancel to abort.",
      {
        parse_mode: 'HTML',
        reply_markup: {
          force_reply: true,
          selective: true,
          input_field_placeholder: "Private buyer note (send '-' to clear, or /cancel)",
        },
      },
    );

    const session: ForceReplyEditSession = {
      kind: 'secret_note',
      chatId,
      userId,
      giftId,
      field: 'secret_note',
      promptMessageId: promptMsg.message_id,
      cardChatId: chatId,
      cardMessageId,
    };

    await ctx.repos.sessions.set(
      editSessionKey(chatId, userId),
      session,
      EDIT_SESSION_TTL_SECONDS,
    );

    const html = formatDmGiftCardHtml(gift, users, userId, defaultCurrency);
    const editingKeyboard = buildDmDetailKeyboard(gift, userId, true);
    await editCardTextSafe(ctx, html, editingKeyboard);
    await ctx.answerCallbackQuery();
  });

  // Cancel secret note edit session: s:ec:<id>
  bot.callbackQuery(/^s:ec:(\d+)$/, async (ctx) => {
    const userId = await ensurePrivateCallback(ctx);
    if (userId === null || ctx.chat === undefined) {
      return;
    }

    const giftId = parsePositiveIntId(ctx.match[1]);
    if (giftId === null) {
      await ctx.answerCallbackQuery({ text: 'Invalid gift ID.', show_alert: true });
      return;
    }

    await ctx.repos.sessions.delete(editSessionKey(ctx.chat.id, userId));

    const [gift, users, defaultCurrency] = await Promise.all([
      ctx.repos.claims.getDmGiftById(userId, giftId),
      ctx.repos.settings.listUsers(),
      resolveDefaultCurrency(ctx),
    ]);

    if (gift !== null) {
      const html = formatDmGiftCardHtml(gift, users, userId, defaultCurrency);
      const keyboard = buildDmDetailKeyboard(gift, userId, false);
      await editCardTextSafe(ctx, html, keyboard);
    }

    await ctx.answerCallbackQuery({ text: 'Edit cancelled.' });
  });

  // -------------------------------------------------------------------------
  // DM ForceReply Message Listener for Secret Notes
  // -------------------------------------------------------------------------

  bot.on('message:text', async (ctx, next) => {
    if (ctx.chat.type !== 'private' || ctx.from === undefined) {
      await next();
      return;
    }

    // Never intercept slash commands.
    if (ctx.msg.text.startsWith('/')) {
      await next();
      return;
    }

    const replyToMessageId = ctx.msg.reply_to_message?.message_id;
    if (replyToMessageId === undefined) {
      await next();
      return;
    }

    const key = editSessionKey(ctx.chat.id, ctx.from.id);
    const session = await ctx.repos.sessions.get<ForceReplyEditSession>(key);
    if (
      session === null ||
      session.kind !== 'secret_note' ||
      session.promptMessageId !== replyToMessageId
    ) {
      await next();
      return;
    }

    const trimmed = ctx.msg.text.trim();
    const noteValue = trimmed === '-' || trimmed.length === 0 ? null : trimmed;

    const updatedClaim = await ctx.repos.claims.setSecretNote(
      ctx.from.id,
      session.giftId,
      noteValue,
    );
    await ctx.repos.sessions.delete(key);

    if (updatedClaim === null) {
      await ctx.reply(
        '⚠️ Could not save secret note. The gift may no longer be active or claimed by you.',
      );
      return;
    }

    const [gift, users, defaultCurrency] = await Promise.all([
      ctx.repos.claims.getDmGiftById(ctx.from.id, session.giftId),
      ctx.repos.settings.listUsers(),
      resolveDefaultCurrency(ctx),
    ]);

    if (gift !== null) {
      const html = formatDmGiftCardHtml(gift, users, ctx.from.id, defaultCurrency);
      const keyboard = buildDmDetailKeyboard(gift, ctx.from.id, false);
      try {
        await ctx.api.editMessageText(session.cardChatId, session.cardMessageId, html, {
          parse_mode: 'HTML',
          reply_markup: keyboard,
          link_preview_options: { is_disabled: true },
        });
      } catch (err) {
        if (isMessageNotModifiedError(err)) {
          // Card text unchanged; proceed to confirmation reply.
        } else if (isMessageNotFoundError(err)) {
          console.warn(
            `[giftbot] Original DM card message ${session.cardMessageId} no longer exists; sending fresh card.`,
          );
          await ctx.reply(html, {
            parse_mode: 'HTML',
            reply_markup: keyboard,
            link_preview_options: { is_disabled: true },
          });
        } else {
          throw err;
        }
      }
    }

    await ctx.reply(
      noteValue === null
        ? '🗑️ Secret note cleared.'
        : '📝 Secret note saved (visible only to you in DM).',
    );
  });
}
