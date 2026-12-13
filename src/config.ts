import type { BotFullInfo } from 'grammy/types';
import type { AppConfig, Env } from './types.ts';

const DEFAULT_CURRENCY_FALLBACK = 'MDL';
const DEFAULT_TIMEZONE_FALLBACK = 'Europe/Chisinau';
const DEFAULT_MINI_APP_URL_FALLBACK = 'https://giftbot.orarul-lectiilor-bot.workers.dev/app';
const DEFAULT_MINI_APP_SHORT_NAME_FALLBACK = 'app';
const WEBHOOK_SECRET_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;
const TELEGRAM_TOKEN_PATTERN = /^\d+:[A-Za-z0-9_-]{20,}$/;
const ISO_CURRENCY_PATTERN = /^[A-Z]{3}$/;
const INTEGER_PATTERN = /^-?\d+$/;
const MINI_APP_SHORT_NAME_PATTERN = /^[A-Za-z0-9_]{3,30}$/;

function requireNonEmptyString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Missing or empty required config variable: ${name}`);
  }
  return value.trim();
}

function parseStrictSafeInteger(raw: string, name: string): number {
  const trimmed = raw.trim();
  if (!INTEGER_PATTERN.test(trimmed)) {
    throw new Error(`Invalid integer for ${name}: "${raw}"`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Integer out of safe range for ${name}: "${raw}"`);
  }
  return parsed;
}

function parseAllowedGroupId(raw: unknown): number {
  const str = requireNonEmptyString(raw, 'ALLOWED_GROUP_ID');
  const groupId = parseStrictSafeInteger(str, 'ALLOWED_GROUP_ID');
  if (groupId >= 0) {
    throw new Error(
      `ALLOWED_GROUP_ID must be a negative integer (Telegram group/supergroup chat ID), got: ${groupId}`,
    );
  }
  return groupId;
}

function parseAllowedUserIds(raw: unknown): readonly [number, number] {
  const str = requireNonEmptyString(raw, 'ALLOWED_USER_IDS');
  const parts = str.split(',').map((part) => part.trim()).filter((part) => part.length > 0);
  if (parts.length !== 2) {
    throw new Error(
      `ALLOWED_USER_IDS must contain exactly 2 comma-separated positive integers, got ${parts.length} value(s)`,
    );
  }
  const first = parseStrictSafeInteger(parts[0], 'ALLOWED_USER_IDS[0]');
  const second = parseStrictSafeInteger(parts[1], 'ALLOWED_USER_IDS[1]');
  if (first <= 0 || second <= 0) {
    throw new Error(
      `ALLOWED_USER_IDS must contain strictly positive integers, got: ${first}, ${second}`,
    );
  }
  if (first === second) {
    throw new Error(`ALLOWED_USER_IDS must contain 2 distinct user IDs, got duplicate: ${first}`);
  }
  return [first, second] as const;
}

function parseOptionalBooleanFlag(
  obj: Record<string, unknown>,
  key: string,
): boolean {
  const val = obj[key];
  if (val === undefined) {
    return false;
  }
  if (typeof val !== 'boolean') {
    throw new Error(`BOT_INFO_JSON.${key} must be a boolean when provided`);
  }
  return val;
}

function parseBotInfo(raw: unknown): BotFullInfo {
  const str = requireNonEmptyString(raw, 'BOT_INFO_JSON');
  let parsed: unknown;
  try {
    parsed = JSON.parse(str);
  } catch (err) {
    throw new Error('BOT_INFO_JSON is not valid JSON', { cause: err });
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('BOT_INFO_JSON must be a JSON object matching Telegram getMe BotFullInfo');
  }

  const obj = parsed as Record<string, unknown>;
  if (typeof obj.id !== 'number' || !Number.isSafeInteger(obj.id) || obj.id <= 0) {
    throw new Error('BOT_INFO_JSON.id must be a positive safe integer');
  }
  if (obj.is_bot !== true) {
    throw new Error('BOT_INFO_JSON.is_bot must be true');
  }
  if (typeof obj.first_name !== 'string' || obj.first_name.trim().length === 0) {
    throw new Error('BOT_INFO_JSON.first_name must be a non-empty string');
  }
  if (typeof obj.username !== 'string' || obj.username.trim().length === 0) {
    throw new Error('BOT_INFO_JSON.username must be a non-empty string');
  }
  if (typeof obj.can_join_groups !== 'boolean') {
    throw new Error('BOT_INFO_JSON.can_join_groups must be a boolean');
  }
  if (typeof obj.can_read_all_group_messages !== 'boolean') {
    throw new Error('BOT_INFO_JSON.can_read_all_group_messages must be a boolean');
  }
  if (typeof obj.supports_inline_queries !== 'boolean') {
    throw new Error('BOT_INFO_JSON.supports_inline_queries must be a boolean');
  }

  return {
    id: obj.id,
    is_bot: true,
    first_name: obj.first_name,
    username: obj.username,
    can_join_groups: obj.can_join_groups,
    can_read_all_group_messages: obj.can_read_all_group_messages,
    supports_inline_queries: obj.supports_inline_queries,
    supports_guest_queries: parseOptionalBooleanFlag(obj, 'supports_guest_queries'),
    needs_inline_query_location: parseOptionalBooleanFlag(obj, 'needs_inline_query_location'),
    can_connect_to_business: parseOptionalBooleanFlag(obj, 'can_connect_to_business'),
    has_main_web_app: parseOptionalBooleanFlag(obj, 'has_main_web_app'),
    has_topics_enabled: parseOptionalBooleanFlag(obj, 'has_topics_enabled'),
    allows_users_to_create_topics: parseOptionalBooleanFlag(obj, 'allows_users_to_create_topics'),
    has_topic_sidebar: parseOptionalBooleanFlag(obj, 'has_topic_sidebar'),
    can_manage_bots: parseOptionalBooleanFlag(obj, 'can_manage_bots'),
    supports_join_request_queries: parseOptionalBooleanFlag(obj, 'supports_join_request_queries'),
  };
}

function parseDefaultCurrency(raw: unknown): string {
  if (raw === undefined || (typeof raw === 'string' && raw.trim().length === 0)) {
    return DEFAULT_CURRENCY_FALLBACK;
  }
  if (typeof raw !== 'string') {
    throw new Error('DEFAULT_CURRENCY must be a 3-letter ISO currency code string');
  }
  const normalized = raw.trim().toUpperCase();
  if (!ISO_CURRENCY_PATTERN.test(normalized)) {
    throw new Error(
      `DEFAULT_CURRENCY must be a 3-letter ISO 4217 code (e.g. MDL, EUR, USD), got: "${raw}"`,
    );
  }
  return normalized;
}

function parseDefaultTimezone(raw: unknown): string {
  if (raw === undefined || (typeof raw === 'string' && raw.trim().length === 0)) {
    return DEFAULT_TIMEZONE_FALLBACK;
  }
  if (typeof raw !== 'string') {
    throw new Error('DEFAULT_TIMEZONE must be a valid IANA timezone string');
  }
  const tz = raw.trim();
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch (err) {
    throw new Error(`DEFAULT_TIMEZONE is not a valid IANA timezone: "${tz}"`, { cause: err });
  }
  return tz;
}

function parseMiniAppUrl(raw: unknown): string {
  if (raw === undefined || (typeof raw === 'string' && raw.trim().length === 0)) {
    return DEFAULT_MINI_APP_URL_FALLBACK;
  }
  if (typeof raw !== 'string') {
    throw new Error('MINI_APP_URL must be an https:// URL string');
  }
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    throw new Error(`MINI_APP_URL is not a valid URL: "${trimmed}"`, { cause: err });
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`MINI_APP_URL must use https:// (got "${parsed.protocol}")`);
  }
  return parsed.toString();
}

function parseMiniAppShortName(raw: unknown): string {
  if (raw === undefined || (typeof raw === 'string' && raw.trim().length === 0)) {
    return DEFAULT_MINI_APP_SHORT_NAME_FALLBACK;
  }
  if (typeof raw !== 'string') {
    throw new Error('MINI_APP_SHORT_NAME must be a string');
  }
  const trimmed = raw.trim();
  if (!MINI_APP_SHORT_NAME_PATTERN.test(trimmed)) {
    throw new Error(
      `MINI_APP_SHORT_NAME must be 3-30 characters matching [A-Za-z0-9_], got: "${trimmed}"`,
    );
  }
  return trimmed;
}

/**
 * Validates and parses all Cloudflare Worker environment bindings on boot.
 * Fails fast with descriptive errors on any missing or malformed configuration.
 */
export function parseConfig(env: Env): AppConfig {
  const telegramBotToken = requireNonEmptyString(env.TELEGRAM_BOT_TOKEN, 'TELEGRAM_BOT_TOKEN');
  if (!TELEGRAM_TOKEN_PATTERN.test(telegramBotToken)) {
    throw new Error(
      'TELEGRAM_BOT_TOKEN must match Telegram BotFather token format "<digits>:<secret>" without whitespace',
    );
  }

  const webhookSecretToken = requireNonEmptyString(
    env.WEBHOOK_SECRET_TOKEN,
    'WEBHOOK_SECRET_TOKEN',
  );
  if (!WEBHOOK_SECRET_PATTERN.test(webhookSecretToken)) {
    throw new Error(
      'WEBHOOK_SECRET_TOKEN must be 1-256 characters containing only A-Z, a-z, 0-9, "_", or "-"',
    );
  }

  const allowedGroupId = parseAllowedGroupId(env.ALLOWED_GROUP_ID);
  const allowedUserIds = parseAllowedUserIds(env.ALLOWED_USER_IDS);
  const botInfo = parseBotInfo(env.BOT_INFO_JSON);
  const defaultCurrency = parseDefaultCurrency(env.DEFAULT_CURRENCY);
  const defaultTimezone = parseDefaultTimezone(env.DEFAULT_TIMEZONE);
  const miniAppUrl = parseMiniAppUrl(env.MINI_APP_URL);
  const miniAppShortName = parseMiniAppShortName(env.MINI_APP_SHORT_NAME);

  return {
    telegramBotToken,
    webhookSecretToken,
    allowedGroupId,
    allowedUserIds,
    botInfo,
    defaultCurrency,
    defaultTimezone,
    miniAppUrl,
    miniAppShortName,
  };
}
