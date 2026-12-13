import { InlineKeyboard } from 'grammy';
import type { Bot } from 'grammy';
import type { BotContext } from '../../types.ts';
import { escapeHtml } from '../format.ts';
import { replaceGroupPanel, tryDeleteMessage } from '../cleanup.ts';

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

function buildGroupMiniAppUrl(botUsername: string, shortName: string): string {
  return `https://t.me/${botUsername}/${shortName}`;
}

export function registerOnboardingHandlers(bot: Bot<BotContext>): void {
  bot.command('app', async (ctx) => {
    const botUsername = requireBotUsername(ctx);

    if (ctx.chat.type === 'private') {
      const kb = new InlineKeyboard().webApp(
        '🎁 Open Gift Gallery',
        ctx.appConfig.miniAppUrl,
      );
      await ctx.reply(
        '🛍️ <b>Secret Gift Gallery</b>\nOpen the Mini App to browse wishlists and secretly claim gifts.',
        {
          parse_mode: 'HTML',
          reply_markup: kb,
        },
      );
      return;
    }

    const kb = new InlineKeyboard()
      .url(
        '🎁 Open Gift Gallery',
        buildGroupMiniAppUrl(botUsername, ctx.appConfig.miniAppShortName),
      )
      .text('✖️ Close', 'ui:close');

    if (ctx.chat.id === ctx.activeGroupId && ctx.msg !== undefined) {
      await tryDeleteMessage(ctx.api, ctx.chat.id, ctx.msg.message_id);
    }

    const sent = await ctx.reply(
      '🎁 <b>Gift Gallery</b>\nOpen the Mini App to browse, filter, add, edit, or secretly claim gifts.',
      {
        parse_mode: 'HTML',
        reply_markup: kb,
      },
    );

    if (ctx.chat.id === ctx.activeGroupId) {
      await replaceGroupPanel(ctx, sent.message_id);
    }
  });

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

      if (payload.startsWith('item_')) {
        const rawId = payload.slice('item_'.length);
        if (!/^[1-9]\d*$/.test(rawId)) {
          await ctx.reply('❌ Invalid gift link.');
          return;
        }
        const giftId = Number(rawId);
        if (!Number.isSafeInteger(giftId) || giftId <= 0) {
          await ctx.reply('❌ Invalid gift link.');
          return;
        }

        const itemUrl = new URL(ctx.appConfig.miniAppUrl);
        itemUrl.searchParams.set('gift', String(giftId));
        const kb = new InlineKeyboard().webApp(
          '🎁 Open Gift in Secret Shop',
          itemUrl.toString(),
        );
        await ctx.reply(
          '🔒 <b>Secret Shop</b>\nTap below to view and claim this gift privately.',
          {
            parse_mode: 'HTML',
            reply_markup: kb,
          },
        );
        return;
      }

      if (payload === 'shop' || payload === 'app') {
        const shopUrl = new URL(ctx.appConfig.miniAppUrl);
        if (payload === 'shop') {
          shopUrl.searchParams.set('tab', 'shop');
        }
        const kb = new InlineKeyboard().webApp(
          '🛍️ Open Secret Shop',
          shopUrl.toString(),
        );
        await ctx.reply(
          '🛍️ <b>Secret Gift Gallery</b>\nOpen the Mini App to browse partner and shared gifts privately.',
          {
            parse_mode: 'HTML',
            reply_markup: kb,
          },
        );
        return;
      }

      const introLine =
        payload === 'pair'
          ? '✅ <b>Private DM connected!</b>'
          : '🎁 <b>Welcome to Gift Bot (Private DM)</b>';

      const welcomeLines = [
        introLine,
        '',
        'Tap the <b>🎁 Gift App</b> menu button below (or use /app) to open the Gift Gallery &amp; Secret Shop.',
        '',
        'In your couple group, just drop a link, photo, forward, or <code>/add</code> to save gift ideas without clutter.',
      ];

      const kb = new InlineKeyboard().webApp(
        '🎁 Open Gift Gallery',
        ctx.appConfig.miniAppUrl,
      );
      await ctx.reply(welcomeLines.join('\n'), {
        parse_mode: 'HTML',
        reply_markup: kb,
      });
      return;
    }

    // Group /start: show DM pairing status + Mini App launcher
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
      '🎁 <b>Couple Gift Bot</b>',
      '',
      ...statusLines,
      '',
      'Open the Gift Gallery below to browse wishlists, add ideas, and secretly claim gifts.',
    ];

    const kb = new InlineKeyboard()
      .url(
        '🎁 Open Gift Gallery',
        buildGroupMiniAppUrl(botUsername, ctx.appConfig.miniAppShortName),
      )
      .row()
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
}
