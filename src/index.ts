import { webhookCallback } from 'grammy';
import type { Api } from 'grammy';
import { constantTimeEqual } from './api/auth.ts';
import { handleApiRequest, type ApiDeps } from './api/router.ts';
import { parseConfig } from './config.ts';
import { createRepositories } from './db/client.ts';
import { sweepExpiredEphemeralMessages } from './bot/cleanup.ts';
import { createBot } from './bot/createBot.ts';
import type { AppConfig, Env, Repositories } from './types.ts';

export { constantTimeEqual };

export async function handleFetch(
  request: Request,
  env: Env,
  _ctx: ExecutionContext,
  deps?: ApiDeps,
): Promise<Response> {
  const url = new URL(request.url);

  if (request.method === 'GET' && url.pathname === '/health') {
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  }

  if (url.pathname.startsWith('/api/')) {
    let config: AppConfig;
    try {
      config = parseConfig(env);
    } catch (err) {
      console.error('[giftbot] Invalid Worker configuration on /api/*:', err);
      return new Response(
        JSON.stringify({ ok: false, error: 'Server configuration error' }),
        {
          status: 500,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        },
      );
    }

    if (!env.DB) {
      console.error('[giftbot] Missing required D1 binding: DB');
      return new Response(
        JSON.stringify({ ok: false, error: 'Database binding missing' }),
        {
          status: 500,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        },
      );
    }

    const repos = createRepositories(env.DB);
    return await handleApiRequest(request, env, config, repos, deps);
  }

  if (request.method === 'POST' && url.pathname === '/webhook') {
    let config: AppConfig;
    try {
      config = parseConfig(env);
    } catch (err) {
      console.error('[giftbot] Invalid Worker configuration on /webhook:', err);
      return new Response(
        JSON.stringify({ ok: false, error: 'Server configuration error' }),
        {
          status: 500,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        },
      );
    }

    const secretHeader = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
    if (secretHeader === null || !constantTimeEqual(secretHeader, config.webhookSecretToken)) {
      return new Response('Unauthorized', { status: 401 });
    }

    if (!env.DB) {
      console.error('[giftbot] Missing required D1 binding: DB');
      return new Response(
        JSON.stringify({ ok: false, error: 'Database binding missing' }),
        {
          status: 500,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        },
      );
    }

    const repos = createRepositories(env.DB);
    const bot = createBot(config, repos);
    const handleWebhook = webhookCallback(bot, 'cloudflare-mod');
    return await handleWebhook(request);
  }

  if ((request.method === 'GET' || request.method === 'HEAD') && env.ASSETS) {
    return await env.ASSETS.fetch(request);
  }

  return new Response('Not Found', { status: 404 });
}

export async function handleScheduled(
  controller: ScheduledController,
  env: Env,
  _ctx: ExecutionContext,
  deps?: { api?: Api; repos?: Repositories },
): Promise<number> {
  const config = parseConfig(env);
  const repos = deps?.repos ?? createRepositories(env.DB);
  const api = deps?.api ?? createBot(config, repos).api;
  const sweptEphemeral = await sweepExpiredEphemeralMessages(api, repos, 25);
  console.log(
    JSON.stringify({
      event: 'scheduled_reminder_tick',
      cron: controller.cron,
      scheduledTime: new Date(controller.scheduledTime).toISOString(),
      timezone: config.defaultTimezone,
      sweptEphemeral,
      message: 'Phase 2 reminder engine will run here.',
    }),
  );
  return sweptEphemeral;
}

const worker: ExportedHandler<Env> = {
  fetch(request, env, ctx) {
    return handleFetch(request, env, ctx);
  },

  async scheduled(controller, env, ctx) {
    await handleScheduled(controller, env, ctx);
  },
};

export default worker;
