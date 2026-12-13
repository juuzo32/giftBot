import type { AppConfig } from '../types.ts';

const textEncoder = new TextEncoder();

export const DEFAULT_INIT_DATA_MAX_AGE_SECONDS = 86_400;
export const FUTURE_CLOCK_SKEW_SECONDS = 300;
export const MEDIA_URL_TTL_SECONDS = 900;

const HEX_64_RE = /^[0-9a-f]{64}$/i;
const INTEGER_RE = /^-?\d+$/;

export type MiniAppMode = 'group' | 'dm';

export interface VerifiedMiniAppUser {
  id: number;
  firstName: string;
  lastName: string | null;
  username: string | null;
  displayName: string;
}

export interface VerifiedMiniAppAuth {
  user: VerifiedMiniAppUser;
  mode: MiniAppMode;
  chatType: string | null;
  authDate: number;
}

export type InitDataAuthResult =
  | { ok: true; auth: VerifiedMiniAppAuth }
  | { ok: false; status: 401 | 403; error: string };

/**
 * Constant-time string comparison using UTF-8 byte XOR accumulation.
 * Never short-circuits on character or length differences.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const bytesA = textEncoder.encode(a);
  const bytesB = textEncoder.encode(b);
  const maxLen = Math.max(bytesA.length, bytesB.length);
  let diff = bytesA.length ^ bytesB.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

function bytesToHex(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

async function hmacSha256Raw(
  keyBytes: Uint8Array,
  data: string,
): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return crypto.subtle.sign('HMAC', key, textEncoder.encode(data));
}

async function hmacSha256Hex(keyBytes: Uint8Array, data: string): Promise<string> {
  const sig = await hmacSha256Raw(keyBytes, data);
  return bytesToHex(sig);
}

/**
 * Extracts raw Telegram WebApp initData from `Authorization: tma <initData>`.
 */
export function extractInitDataFromRequest(request: Request): string | null {
  const authHeader = request.headers.get('Authorization');
  if (authHeader === null) {
    return null;
  }
  const match = /^tma\s+(.+)$/i.exec(authHeader.trim());
  if (match === null) {
    return null;
  }
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

function resolveMiniAppMode(params: URLSearchParams): {
  mode: MiniAppMode;
  chatType: string | null;
} {
  const chatType = params.get('chat_type');
  if (chatType !== null) {
    const normalized = chatType.trim().toLowerCase();
    if (normalized === 'private' || normalized === 'sender') {
      return { mode: 'dm', chatType: normalized };
    }
    // Fail-closed for group, supergroup, channel, or any unrecognized chat_type.
    return { mode: 'group', chatType: normalized };
  }

  const rawChat = params.get('chat');
  if (rawChat !== null) {
    try {
      const parsed = JSON.parse(rawChat) as unknown;
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'type' in parsed &&
        typeof (parsed as { type: unknown }).type === 'string'
      ) {
        const parsedType = (parsed as { type: string }).type.trim().toLowerCase();
        if (parsedType === 'private') {
          return { mode: 'dm', chatType: parsedType };
        }
        return { mode: 'group', chatType: parsedType };
      }
    } catch {
      return { mode: 'group', chatType: null };
    }
    return { mode: 'group', chatType: null };
  }

  // Telegram DM Menu Button (setChatMenuButton) and private inline web_app buttons
  // omit chat_type/chat and pass query_id instead.
  const queryId = params.get('query_id');
  if (queryId !== null && queryId.trim().length > 0) {
    return { mode: 'dm', chatType: null };
  }

  // Default fail-closed to group mode so claim/secret views never leak unexpectedly.
  return { mode: 'group', chatType: null };
}

function parseTelegramUser(rawUser: string | null): VerifiedMiniAppUser | null {
  if (rawUser === null || rawUser.trim().length === 0) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawUser);
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const obj = parsed as Record<string, unknown>;
  if (typeof obj.id !== 'number' || !Number.isSafeInteger(obj.id) || obj.id <= 0) {
    return null;
  }

  const firstName =
    typeof obj.first_name === 'string' ? obj.first_name.trim() : '';
  const lastName =
    typeof obj.last_name === 'string' && obj.last_name.trim().length > 0
      ? obj.last_name.trim()
      : null;
  const username =
    typeof obj.username === 'string' && obj.username.trim().length > 0
      ? obj.username.trim()
      : null;

  const fullName = [firstName, lastName].filter(Boolean).join(' ').trim();
  const displayName =
    fullName.length > 0 ? fullName : username ?? String(obj.id);

  return {
    id: obj.id,
    firstName: firstName.length > 0 ? firstName : displayName,
    lastName,
    username,
    displayName,
  };
}

/**
 * Cryptographically verifies Telegram Mini App `initData` (HMAC-SHA256 with
 * "WebAppData" key derivation), checks freshness and allowlist membership,
 * and derives the server-enforced surface mode (`group` vs `dm`).
 */
export async function verifyInitData(
  rawInitData: string,
  config: AppConfig,
  options?: { nowMs?: number; maxAgeSeconds?: number },
): Promise<InitDataAuthResult> {
  if (typeof rawInitData !== 'string' || rawInitData.trim().length === 0) {
    return { ok: false, status: 401, error: 'Missing Telegram initData' };
  }

  const params = new URLSearchParams(rawInitData);
  const hash = params.get('hash');
  if (hash === null || !HEX_64_RE.test(hash)) {
    return { ok: false, status: 401, error: 'Missing or malformed initData hash' };
  }

  const authDateRaw = params.get('auth_date');
  if (authDateRaw === null || !INTEGER_RE.test(authDateRaw.trim())) {
    return { ok: false, status: 401, error: 'Missing or invalid initData auth_date' };
  }
  const authDate = Number(authDateRaw.trim());
  if (!Number.isSafeInteger(authDate) || authDate <= 0) {
    return { ok: false, status: 401, error: 'Invalid initData auth_date' };
  }

  const entries: Array<[string, string]> = [];
  for (const [key, value] of params.entries()) {
    if (key !== 'hash') {
      entries.push([key, value]);
    }
  }
  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join('\n');

  const secretKeyBuffer = await hmacSha256Raw(
    textEncoder.encode('WebAppData'),
    config.telegramBotToken,
  );
  const expectedHash = await hmacSha256Hex(
    new Uint8Array(secretKeyBuffer),
    dataCheckString,
  );

  if (!constantTimeEqual(expectedHash, hash.toLowerCase())) {
    return { ok: false, status: 401, error: 'Invalid initData signature' };
  }

  const nowMs = options?.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const maxAgeSeconds = options?.maxAgeSeconds ?? DEFAULT_INIT_DATA_MAX_AGE_SECONDS;

  if (nowSec - authDate > maxAgeSeconds) {
    return { ok: false, status: 401, error: 'Telegram initData session expired' };
  }
  if (authDate - nowSec > FUTURE_CLOCK_SKEW_SECONDS) {
    return { ok: false, status: 401, error: 'Invalid future initData auth_date' };
  }

  const user = parseTelegramUser(params.get('user'));
  if (user === null) {
    return { ok: false, status: 401, error: 'Missing or invalid Telegram user in initData' };
  }

  if (!config.allowedUserIds.includes(user.id)) {
    return { ok: false, status: 403, error: 'User is not authorized for this Gift Bot' };
  }

  const { mode, chatType } = resolveMiniAppMode(params);

  return {
    ok: true,
    auth: {
      user,
      mode,
      chatType,
      authDate,
    },
  };
}

/**
 * Generates a short-lived HMAC-signed URL path for proxying Telegram media bytes
 * without exposing `TELEGRAM_BOT_TOKEN` to the browser.
 */
export async function signMediaUrl(
  mediaId: number,
  secret: string,
  nowMs = Date.now(),
): Promise<string> {
  if (!Number.isSafeInteger(mediaId) || mediaId <= 0) {
    throw new TypeError(`mediaId must be a positive safe integer, got: ${mediaId}`);
  }
  const exp = Math.floor(nowMs / 1000) + MEDIA_URL_TTL_SECONDS;
  const payload = `media:${mediaId}:${exp}`;
  const sig = await hmacSha256Hex(textEncoder.encode(secret), payload);
  return `/api/media/${mediaId}?exp=${exp}&sig=${sig}`;
}

/**
 * Verifies a signed `/api/media/:mediaId?exp=<unix>&sig=<hmac>` URL.
 */
export async function verifyMediaSignature(
  mediaId: number,
  expRaw: string | null,
  sigRaw: string | null,
  secret: string,
  nowMs = Date.now(),
): Promise<boolean> {
  if (!Number.isSafeInteger(mediaId) || mediaId <= 0) {
    return false;
  }
  if (expRaw === null || !INTEGER_RE.test(expRaw.trim())) {
    return false;
  }
  if (sigRaw === null || !HEX_64_RE.test(sigRaw.trim())) {
    return false;
  }

  const exp = Number(expRaw.trim());
  const nowSec = Math.floor(nowMs / 1000);
  if (
    !Number.isSafeInteger(exp) ||
    exp < nowSec ||
    exp > nowSec + MEDIA_URL_TTL_SECONDS + 60
  ) {
    return false;
  }

  const payload = `media:${mediaId}:${exp}`;
  const expectedSig = await hmacSha256Hex(textEncoder.encode(secret), payload);
  return constantTimeEqual(expectedSig, sigRaw.trim().toLowerCase());
}
