import { Bot } from 'grammy';
import type { AppConfig, BotContext, Repositories } from '../types.ts';
import {
  createAccessControlMiddleware,
  createDependenciesMiddleware,
} from './middleware.ts';
import { registerSecretHandlers } from './handlers/secret.ts';
import { registerOnboardingHandlers } from './handlers/onboarding.ts';
import { registerBrowseHandlers } from './handlers/browse.ts';
import { registerCaptureHandlers } from './handlers/capture.ts';

/**
 * Constructs and wires the grammY Bot instance with injected `botInfo`
 * (avoiding cold-start `getMe` subrequests on Cloudflare Workers), strict
 * middleware ordering, and fail-loud error handling.
 */
export function createBot(config: AppConfig, repos: Repositories): Bot<BotContext> {
  const bot = new Bot<BotContext>(config.telegramBotToken, {
    botInfo: config.botInfo,
  });

  // Middleware order: inject dependencies -> enforce fail-closed allowlist.
  bot.use(createDependenciesMiddleware(config, repos));
  bot.use(createAccessControlMiddleware());

  // Handler order: secret DM/guardrails -> onboarding -> browse/edit -> auto-capture.
  registerSecretHandlers(bot);
  registerOnboardingHandlers(bot);
  registerBrowseHandlers(bot);
  registerCaptureHandlers(bot);

  // Fail loudly on unhandled errors rather than swallowing them silently.
  bot.catch((err) => {
    console.error('[giftbot] Unhandled bot error:', err.error);
    throw err.error;
  });

  return bot;
}
