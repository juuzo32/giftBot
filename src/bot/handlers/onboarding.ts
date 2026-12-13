import { GrammyError, InlineKeyboard } from 'grammy';
import type { Bot } from 'grammy';
import type {
  AutoCaptureMode,
  BotContext,
  GroupSettingsRow,
  ShopFilterState,
} from '../../types.ts';
import {
  buildDmDetailKeyboard,
  buildDmShopMessage,
  encodeShopCallback,
  escapeHtml,
  formatDmGiftCardHtml,
} from '../format.ts';
import { replaceGroupPanel, tryDeleteMessage } from '../cleanup.ts';

const SHOP_PAGE_SIZE = 5;

const DEFAULT_SHOP_FILTER: ShopFilterState = {
  owner: 'all',
  priority: null,
  sort: 'priority',
  page: 1,
};

const VALID_CAPTURE_MODES: ReadonlySet<string> = new Set(['prompt', 'auto', 'off']);
const VALID_CURRENCIES: ReadonlySet<string> = new Set(['MDL', 'EUR', 'USD', 'RON']);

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

function buildDisplayName(ctx: BotContext): string {
  if (ctx.from === undefined) {
    throw new Error('Missing sender on command');
  }
  const full = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ').trim();
  return full.length > 0 ? full : ctx.from.username ?? String(ctx.from.id);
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

function buildSettingsMessage(settings: GroupSettingsRow): {
  text: string;
  reply_markup: InlineKeyboard;
} {
  const captureLabels: Readonly<Record<AutoCaptureMode, string>> = {
    prompt: 'Prompt ("Save this gift?")',
    auto: 'Auto-save immediately',
    off: 'Off (manual /add or #gift only)',
  };

  const lines = [
    '⚙️ <b>Gift Bot Settings</b>',
    '',
    `📥 <b>Auto-capture:</b> ${escapeHtml(captureLabels[settings.auto_capture_mode])}`,
    `📷 <b>Photo prompts:</b> ${settings.photo_prompt === 1 ? 'On' : 'Off'}`,
    `💱 <b>Default currency:</b> ${escapeHtml(settings.default_currency)}`,
  ];

  const kb = new InlineKeyboard()
    .text(
      settings.auto_capture_mode === 'prompt' ? '✓ Prompt' : 'Prompt',
      'cfg:cap:prompt',
    )
    .text(
      settings.auto_capture_mode === 'auto' ? '✓ Auto' : 'Auto',
      'cfg:cap:auto',
    )
    .text(
      settings.auto_capture_mode === 'off' ? '✓ Off' : 'Off',
      'cfg:cap:off',
    )
    .row()
    .text(
      settings.photo_prompt === 1 ? '✓ 📷 Photos: On' : '📷 Photos: On',
      'cfg:pho:1',
    )
    .text(
      settings.photo_prompt === 0 ? '✓ 📷 Photos: Off' : '📷 Photos: Off',
      'cfg:pho:0',
    )
    .row();

  for (const cur of ['MDL', 'EUR', 'USD', 'RON'] as const) {
    kb.text(
      settings.default_currency === cur ? `✓ ${cur}` : cur,
      `cfg:cur:${cur}`,
    );
  }

  kb.row().text('✖️ Close', 'ui:close');

  return { text: lines.join('\n'), reply_markup: kb };
}

export function registerOnboardingHandlers(bot: Bot<BotContext>): void {
  bot.command('start', async (ctx) => {
    if (ctx.from === undefined) {
      throw new Error('Missing sender on /start command');
    }

    const botUsername = requireBotUsername(ctx);

    if (ctx.chat.type === 'private') {
      await ctx.repos.settings.upsertUser({
        userId: ctx.from.id,
        username: ctx.from.username ?? null,
        displayName: buildDisplayName(ctx),
        dmChatId: ctx.chat.id,
        timezone: ctx.appConfig.defaultTimezone,
      });

      const payload = typeof ctx.match === 'string' ? ctx.match.trim() : '';
      const settings = await getActiveSettings(ctx);

      if (payload === 'shop') {
        const [result, users] = await Promise.all([
          ctx.repos.claims.listShoppableGifts(ctx.from.id, {
            owner: DEFAULT_SHOP_FILTER.owner,
            priority: DEFAULT_SHOP_FILTER.priority,
            sort: DEFAULT_SHOP_FILTER.sort,
            page: DEFAULT_SHOP_FILTER.page,
            pageSize: SHOP_PAGE_SIZE,
          }),
          ctx.repos.settings.listUsers(),
        ]);
        const msg = buildDmShopMessage(
          result,
          DEFAULT_SHOP_FILTER,
          users,
          settings.default_currency,
        );
        await ctx.reply(msg.text, {
          parse_mode: 'HTML',
          reply_markup: msg.reply_markup,
          link_preview_options: { is_disabled: true },
        });
        return;
      }

      if (payload.startsWith('item_')) {
        const rawId = payload.slice('item_'.length);
        if (!/^\d+$/.test(rawId)) {
          await ctx.reply('❌ Invalid gift link.');
          return;
        }
        const giftId = Number(rawId);
        if (!Number.isSafeInteger(giftId) || giftId <= 0) {
          await ctx.reply('❌ Invalid gift link.');
          return;
        }

        const [gift, users] = await Promise.all([
          ctx.repos.claims.getDmGiftById(ctx.from.id, giftId),
          ctx.repos.settings.listUsers(),
        ]);
        if (gift === null) {
          await ctx.reply(
            '🔒 Gift not found, or it belongs to your own wishlist (secret actions are hidden so nothing gets spoiled).',
          );
          return;
        }

        const text = formatDmGiftCardHtml(
          gift,
          users,
          ctx.from.id,
          settings.default_currency,
        );
        const replyMarkup = buildDmDetailKeyboard(gift, ctx.from.id, false);
        await ctx.reply(text, {
          parse_mode: 'HTML',
          reply_markup: replyMarkup,
          link_preview_options: { is_disabled: true },
        });
        return;
      }

      const introLine =
        payload === 'pair'
          ? '✅ <b>Private DM connected!</b>'
          : '🎁 <b>Welcome to Gift Bot (Private DM)</b>';

      const welcomeLines = [
        introLine,
        '',
        'Use this private chat for secret shopping without spoiling surprises:',
        '• /shop — Browse partner &amp; shared gifts, claim or mark purchased secretly',
        '• /claimed — View gifts you claimed or bought, plus your private buyer notes',
        '• /list — Browse wishlists',
        '• /add — Add a gift directly',
        '',
        'In your couple group, just drop a link, photo, forward, or <code>#gift</code> to save ideas.',
      ];

      const kb = new InlineKeyboard().text(
        '🛍️ Open Secret Shop',
        encodeShopCallback(DEFAULT_SHOP_FILTER),
      );
      await ctx.reply(welcomeLines.join('\n'), {
        parse_mode: 'HTML',
        reply_markup: kb,
      });
      return;
    }

    // Group /start: show DM pairing status for both allowed partners
    const users = await ctx.repos.settings.listUsers();
    const statusLines = ctx.appConfig.allowedUserIds.map((allowedId) => {
      const user = users.find((u) => u.user_id === allowedId);
      const label = user !== undefined ? user.display_name : `Partner (${allowedId})`;
      const paired = user !== undefined && user.dm_chat_id !== null;
      return paired
        ? `✅ ${escapeHtml(label)} — Private DM connected`
        : `⏳ ${escapeHtml(label)} — Private DM not started yet`;
    });

    const lines = [
      '🎁 <b>Couple Gift Bot — Pairing Status</b>',
      '',
      ...statusLines,
      '',
      'Each partner should tap the button below once so secret claiming works in private DM.',
    ];

    const kb = new InlineKeyboard()
      .url('🔒 Start Private DM', `https://t.me/${botUsername}?start=pair`)
      .text('✖️ Close', 'ui:close');
    if (ctx.chat.id === ctx.activeGroupId && ctx.msg !== undefined) {
      await tryDeleteMessage(ctx.api, ctx.chat.id, ctx.msg.message_id);
    }
    const sent = await ctx.reply(lines.join('\n'), {
      parse_mode: 'HTML',
      reply_markup: kb,
    });
    if (ctx.chat.id === ctx.activeGroupId) {
      await replaceGroupPanel(ctx, sent.message_id);
    }
  });

  bot.command('help', async (ctx) => {
    if (ctx.chat.type === 'private') {
      const dmHelp = [
        '🎁 <b>Gift Bot Help (Private DM)</b>',
        '',
        '<b>Secret Shopping (DM-only):</b>',
        '• /shop — Browse partner &amp; shared gifts and claim/purchase secretly',
        '• /claimed — Your claimed &amp; purchased gifts and private notes',
        '',
        '<b>Wishlists &amp; Settings:</b>',
        '• /list [mine|partner|shared] — Browse wishlists',
        '• /add [text/url] [price] — Add a gift (or reply to a message/photo)',
        '• /settings — Auto-capture, photo prompts, and default currency',
        '• /cancel — Cancel an active edit prompt',
      ];
      await ctx.reply(dmHelp.join('\n'), { parse_mode: 'HTML' });
      return;
    }

    const groupHelp = [
      '🎁 <b>Gift Bot Help (Group)</b>',
      '',
      '<b>Commands:</b>',
      '• /add [text/url] [price] — Add a gift (also works when replying to a message or photo)',
      '• /list [mine|partner|shared] — Browse &amp; filter wishlists',
      '• /settings — Configure auto-capture, photo prompts, and currency',
      '• /start — Check private DM pairing status',
      '• /cancel — Cancel an active edit prompt',
      '',
      '<b>Quick Shortcuts:</b>',
      '• Share a link, photo, forwarded message, or add <code>#gift</code>',
      '• Reply to any bot gift card with <code>/p1</code>–<code>/p4</code> or <code>/price 450 MDL</code>',
      '',
      '🔒 Secret claiming (/shop, /claimed) works only in private DM so surprises stay hidden.',
    ];
    if (ctx.chat.id === ctx.activeGroupId && ctx.msg !== undefined) {
      await tryDeleteMessage(ctx.api, ctx.chat.id, ctx.msg.message_id);
    }
    const sent = await ctx.reply(groupHelp.join('\n'), {
      parse_mode: 'HTML',
      reply_markup: new InlineKeyboard().text('✖️ Close', 'ui:close'),
    });
    if (ctx.chat.id === ctx.activeGroupId) {
      await replaceGroupPanel(ctx, sent.message_id);
    }
  });

  bot.command('settings', async (ctx) => {
    const settings = await getActiveSettings(ctx);
    const msg = buildSettingsMessage(settings);
    if (ctx.chat.id === ctx.activeGroupId && ctx.msg !== undefined) {
      await tryDeleteMessage(ctx.api, ctx.chat.id, ctx.msg.message_id);
    }
    const sent = await ctx.reply(msg.text, {
      parse_mode: 'HTML',
      reply_markup: msg.reply_markup,
    });
    if (ctx.chat.id === ctx.activeGroupId) {
      await replaceGroupPanel(ctx, sent.message_id);
    }
  });

  bot.callbackQuery('ui:close', async (ctx) => {
    const chatId = ctx.chat?.id;
    const msgId = ctx.callbackQuery.message?.message_id;
    if (chatId !== undefined && msgId !== undefined) {
      await tryDeleteMessage(ctx.api, chatId, msgId);
      if (chatId === ctx.activeGroupId) {
        const settings = await ctx.repos.settings.getGroupSettings();
        if (settings?.active_panel_message_id === msgId) {
          await ctx.repos.settings.setActivePanelMessageId(null);
        }
      }
    }
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery(/^cfg:(cap|pho|cur):(.+)$/, async (ctx) => {
    const kind = ctx.match[1];
    const value = ctx.match[2];

    let updated: GroupSettingsRow;
    if (kind === 'cap') {
      if (!VALID_CAPTURE_MODES.has(value)) {
        await ctx.answerCallbackQuery({ text: 'Invalid capture mode.', show_alert: true });
        return;
      }
      updated = await ctx.repos.settings.updateGroupSettings({
        autoCaptureMode: value as AutoCaptureMode,
      });
    } else if (kind === 'pho') {
      if (value !== '0' && value !== '1') {
        await ctx.answerCallbackQuery({ text: 'Invalid photo prompt value.', show_alert: true });
        return;
      }
      updated = await ctx.repos.settings.updateGroupSettings({
        photoPrompt: value === '1' ? 1 : 0,
      });
    } else if (kind === 'cur') {
      if (!VALID_CURRENCIES.has(value)) {
        await ctx.answerCallbackQuery({ text: 'Unsupported currency.', show_alert: true });
        return;
      }
      updated = await ctx.repos.settings.updateGroupSettings({
        defaultCurrency: value,
      });
    } else {
      await ctx.answerCallbackQuery({ text: 'Unknown setting.', show_alert: true });
      return;
    }

    const msg = buildSettingsMessage(updated);
    try {
      await ctx.editMessageText(msg.text, {
        parse_mode: 'HTML',
        reply_markup: msg.reply_markup,
      });
    } catch (err) {
      if (!isMessageNotModifiedError(err)) {
        throw err;
      }
    }
    await ctx.answerCallbackQuery({ text: 'Settings updated' });
  });
}
