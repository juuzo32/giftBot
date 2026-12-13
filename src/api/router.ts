import {
  extractInitDataFromRequest,
  signMediaUrl,
  verifyInitData,
  verifyMediaSignature,
  type VerifiedMiniAppAuth,
} from './auth.ts';
import {
  EXTERNAL_MEDIA_PREFIX,
  buildExternalMediaInput,
  extractLinkPreviewImage,
  isPublicHttpUrl,
} from './linkPreview.ts';
import { normalizeUrl, parsePriceInput } from '../bot/format.ts';
import { parseUserLanguage } from '../bot/i18n.ts';
import { notifyGroupGiftAdded } from '../bot/notify.ts';
import type {
  AppConfig,
  AppLanguage,
  AutoCaptureMode,
  DmGiftView,
  GiftClaimRow,
  GiftMediaRow,
  GiftVisibility,
  GiftWithMedia,
  GroupSettingsRow,
  ListOwnerFilter,
  ListSortMode,
  NewGiftMediaInput,
  OwnerType,
  Priority,
  Repositories,
  UpdateGroupGiftInput,
  UpdateGroupSettingsInput,
  UserRow,
} from '../types.ts';

const ISO_CURRENCY_RE = /^[A-Z]{3}$/;
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const DATA_IMAGE_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
const MAX_TITLE_LENGTH = 200;
const MAX_NOTES_LENGTH = 2000;
const MAX_SECRET_NOTE_LENGTH = 1000;
const MAX_REACTION_NOTE_LENGTH = 500;
const MAX_MAJOR_PRICE = 1_000_000_000;
const MAX_GALLERY_ITEMS = 1000;
const MAX_UPLOAD_PHOTOS = 5;
const MAX_UPLOAD_PHOTO_BYTES = 600_000;
const BROWSER_MEDIA_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const VALID_OWNERS = new Set(['all', 'mine', 'partner', 'shared']);
const VALID_SORTS = new Set<ListSortMode>(['priority', 'newest', 'price_asc', 'price_desc']);
const VALID_BUDGETS = new Set(['under_500', '500_1500', '1500_3000', 'over_3000', 'none']);
const VALID_CAPTURE_MODES = new Set<AutoCaptureMode>(['prompt', 'auto', 'off']);
const VALID_LANGUAGES = new Set<AppLanguage>(['en', 'ro', 'ru']);

export interface ApiDeps {
  fetchFn?: typeof fetch;
  nowMs?: () => number;
}

export interface ApiMediaDto {
  id: number;
  media_type: GiftMediaRow['media_type'];
  position: number;
  url: string;
}

export interface ApiClaimDto {
  claimed_by_user_id: number;
  state: GiftClaimRow['state'];
  secret_note: string | null;
  claimed_at: string;
  purchased_at: string | null;
}

export interface ApiGiftDto {
  id: number;
  visibility: GiftWithMedia['visibility'];
  owner_type: OwnerType;
  owner_user_id: number | null;
  added_by_user_id: number;
  title: string;
  notes: string | null;
  priority: Priority;
  price_minor: number | null;
  currency: string | null;
  url: string | null;
  status: GiftWithMedia['status'];
  created_at: string;
  updated_at: string;
  gifted_at: string | null;
  media: ApiMediaDto[];
  canClaim: boolean;
  claim?: ApiClaimDto | null;
}

export interface ApiUserDto {
  user_id: number;
  username: string | null;
  display_name: string;
  timezone: string;
  dm_connected: boolean;
}

export interface ApiSettingsDto {
  default_currency: string;
  auto_capture_mode: AutoCaptureMode;
  photo_prompt: boolean;
  partner_labels: Record<string, string>;
  timezone: string;
  language: AppLanguage;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function errorJson(status: number, error: string): Response {
  return jsonResponse({ ok: false, error }, status);
}

function parsePositiveInt(raw: string): number | null {
  if (!POSITIVE_INT_RE.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function parsePartnerLabelsJson(raw: string): Record<string, string> {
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

function formatUserDto(user: UserRow): ApiUserDto {
  return {
    user_id: user.user_id,
    username: user.username,
    display_name: user.display_name,
    timezone: user.timezone,
    dm_connected: user.dm_chat_id !== null,
  };
}

function parsePrefsObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return { ...(parsed as Record<string, unknown>) };
    }
    return {};
  } catch {
    return {};
  }
}

function formatSettingsDto(
  groupSettings: GroupSettingsRow,
  userTimezone: string,
  userLanguage: AppLanguage,
): ApiSettingsDto {
  return {
    default_currency: groupSettings.default_currency,
    auto_capture_mode: groupSettings.auto_capture_mode,
    photo_prompt: groupSettings.photo_prompt === 1,
    partner_labels: parsePartnerLabelsJson(groupSettings.partner_labels_json),
    timezone: userTimezone,
    language: userLanguage,
  };
}

async function signMediaList(
  media: ReadonlyArray<GiftMediaRow>,
  secret: string,
  nowMs: number,
): Promise<ApiMediaDto[]> {
  return Promise.all(
    media.map(async (item) => ({
      id: item.id,
      media_type: item.media_type,
      position: item.position,
      url: await signMediaUrl(item.id, secret, nowMs),
    })),
  );
}

function serializeClaim(claim: GiftClaimRow | null): ApiClaimDto | null {
  if (claim === null) {
    return null;
  }
  return {
    claimed_by_user_id: claim.claimed_by_user_id,
    state: claim.state,
    secret_note: claim.secret_note,
    claimed_at: claim.claimed_at,
    purchased_at: claim.purchased_at,
  };
}

function isOwnGift(gift: Pick<GiftWithMedia, 'owner_type' | 'owner_user_id'>, userId: number): boolean {
  return gift.owner_type === 'user' && gift.owner_user_id === userId;
}

async function serializeGiftForResponse(
  gift: GiftWithMedia,
  requesterUserId: number,
  claimOrNull: GiftClaimRow | null,
  secret: string,
  nowMs: number,
): Promise<ApiGiftDto> {
  const media = await signMediaList(gift.media, secret, nowMs);
  const base: ApiGiftDto = {
    id: gift.id,
    visibility: gift.visibility,
    owner_type: gift.owner_type,
    owner_user_id: gift.owner_user_id,
    added_by_user_id: gift.added_by_user_id,
    title: gift.title,
    notes: gift.notes,
    priority: gift.priority,
    price_minor: gift.price_minor,
    currency: gift.currency,
    url: gift.url,
    status: gift.status,
    created_at: gift.created_at,
    updated_at: gift.updated_at,
    gifted_at: gift.gifted_at,
    media,
    canClaim: false,
  };

  // Server-enforced spoiler boundary:
  // Requester's own wishlist items NEVER include a `claim` key.
  if (isOwnGift(gift, requesterUserId)) {
    return base;
  }

  return {
    ...base,
    canClaim: true,
    claim: serializeClaim(claimOrNull),
  };
}

function resolvePartnerId(config: AppConfig, userId: number): number | null {
  const other = config.allowedUserIds.find((id) => id !== userId);
  return other ?? null;
}

function inferMimeType(filePath: string, upstreamType: string | null): string {
  if (
    upstreamType !== null &&
    upstreamType.trim().length > 0 &&
    !upstreamType.toLowerCase().includes('application/octet-stream')
  ) {
    return upstreamType;
  }
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  return 'application/octet-stream';
}

function decodeDataImageUrl(
  rawDataUrl: string,
): { mime: string; bytes: Uint8Array } | null {
  const match = DATA_IMAGE_RE.exec(rawDataUrl);
  if (match === null) {
    return null;
  }
  const mime = match[1];
  const base64 = match[2];
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { mime, bytes };
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

async function parseUploadedPhotos(
  raw: unknown,
): Promise<{ ok: true; media: NewGiftMediaInput[] } | { ok: false; error: string }> {
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'photos must be an array of image data URLs' };
  }
  if (raw.length > MAX_UPLOAD_PHOTOS) {
    return { ok: false, error: `Maximum ${MAX_UPLOAD_PHOTOS} photos allowed` };
  }
  const media: NewGiftMediaInput[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      return { ok: false, error: 'Each photo must be a valid image data URL' };
    }
    const trimmed = item.trim();
    const decoded = decodeDataImageUrl(trimmed);
    if (
      decoded === null ||
      decoded.bytes.byteLength === 0 ||
      decoded.bytes.byteLength > MAX_UPLOAD_PHOTO_BYTES
    ) {
      return {
        ok: false,
        error: `Each photo must be a JPEG, PNG, or WebP image under ${Math.round(MAX_UPLOAD_PHOTO_BYTES / 1000)} KB`,
      };
    }
    const hash = await sha256Hex(trimmed);
    media.push({
      fileId: trimmed,
      fileUniqueId: `up:${hash.slice(0, 48)}`,
      mediaType: 'photo',
    });
  }
  return { ok: true, media };
}

async function handleMediaProxy(
  request: Request,
  url: URL,
  mediaIdRaw: string,
  config: AppConfig,
  repos: Repositories,
  fetchFn: typeof fetch,
  nowMs: number,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return errorJson(405, 'Method not allowed');
  }

  const mediaId = parsePositiveInt(mediaIdRaw);
  if (mediaId === null) {
    return errorJson(400, 'Invalid media ID');
  }

  const exp = url.searchParams.get('exp');
  const sig = url.searchParams.get('sig');
  const validSig = await verifyMediaSignature(
    mediaId,
    exp,
    sig,
    config.webhookSecretToken,
    nowMs,
  );
  if (!validSig) {
    return errorJson(403, 'Invalid or expired media signature');
  }

  const media = await repos.gifts.getMediaById(mediaId);
  if (media === null) {
    return errorJson(404, 'Media not found');
  }

  if (media.file_id.startsWith('data:image/')) {
    const decoded = decodeDataImageUrl(media.file_id);
    if (decoded === null) {
      return errorJson(500, 'Corrupted stored image data');
    }
    return new Response(request.method === 'HEAD' ? null : decoded.bytes, {
      status: 200,
      headers: {
        'content-type': decoded.mime,
        'content-length': String(decoded.bytes.byteLength),
        'cache-control': 'private, max-age=900',
        'x-content-type-options': 'nosniff',
      },
    });
  }

  if (media.file_id.startsWith(EXTERNAL_MEDIA_PREFIX)) {
    const externalRawUrl = media.file_id.slice(EXTERNAL_MEDIA_PREFIX.length);
    const validatedUrl = isPublicHttpUrl(externalRawUrl);
    if (validatedUrl === null) {
      return errorJson(403, 'Blocked external media URL');
    }

    let externalRes: Response;
    try {
      externalRes = await fetchFn(validatedUrl.toString(), {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(5000),
        headers: {
          'user-agent': BROWSER_MEDIA_USER_AGENT,
          accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
      });
    } catch (err) {
      console.error('[giftbot] External preview media fetch error:', err);
      return errorJson(502, 'Failed to download external preview image');
    }

    if (!externalRes.ok) {
      return errorJson(502, `External preview image returned HTTP ${externalRes.status}`);
    }

    if (externalRes.url && externalRes.url.length > 0 && isPublicHttpUrl(externalRes.url) === null) {
      return errorJson(403, 'Blocked external media redirect');
    }

    const externalContentType = (externalRes.headers.get('content-type') ?? '').trim();
    if (!externalContentType.toLowerCase().startsWith('image/')) {
      return errorJson(502, 'External media URL did not return an image');
    }

    const headers = new Headers({
      'content-type': externalContentType,
      'cache-control': 'private, max-age=900',
      'x-content-type-options': 'nosniff',
    });
    const contentLength = externalRes.headers.get('content-length');
    if (contentLength !== null) {
      headers.set('content-length', contentLength);
    }

    return new Response(request.method === 'HEAD' ? null : externalRes.body, {
      status: 200,
      headers,
    });
  }

  const getFileUrl = `https://api.telegram.org/bot${config.telegramBotToken}/getFile?file_id=${encodeURIComponent(media.file_id)}`;
  let getFileRes: Response;
  try {
    getFileRes = await fetchFn(getFileUrl);
  } catch (err) {
    console.error('[giftbot] Telegram getFile network error:', err);
    return errorJson(502, 'Failed to fetch media metadata from Telegram');
  }

  if (!getFileRes.ok) {
    return errorJson(502, `Telegram getFile returned HTTP ${getFileRes.status}`);
  }

  let getFileJson: { ok?: boolean; result?: { file_path?: string } };
  try {
    getFileJson = (await getFileRes.json()) as {
      ok?: boolean;
      result?: { file_path?: string };
    };
  } catch {
    return errorJson(502, 'Invalid JSON from Telegram getFile');
  }

  const filePath = getFileJson.result?.file_path;
  if (getFileJson.ok !== true || typeof filePath !== 'string' || filePath.trim().length === 0) {
    return errorJson(502, 'Telegram getFile did not return a valid file_path');
  }

  const normalizedPath = filePath.replace(/^\/+/, '');
  const fileUrl = `https://api.telegram.org/file/bot${config.telegramBotToken}/${normalizedPath}`;
  let upstreamRes: Response;
  try {
    upstreamRes = await fetchFn(fileUrl);
  } catch (err) {
    console.error('[giftbot] Telegram file download network error:', err);
    return errorJson(502, 'Failed to download media bytes from Telegram');
  }

  if (!upstreamRes.ok) {
    return errorJson(502, `Telegram file download returned HTTP ${upstreamRes.status}`);
  }

  const contentType = inferMimeType(
    normalizedPath,
    upstreamRes.headers.get('content-type'),
  );
  const headers = new Headers({
    'content-type': contentType,
    'cache-control': 'private, max-age=900',
    'x-content-type-options': 'nosniff',
  });
  const contentLength = upstreamRes.headers.get('content-length');
  if (contentLength !== null) {
    headers.set('content-length', contentLength);
  }

  return new Response(request.method === 'HEAD' ? null : upstreamRes.body, {
    status: 200,
    headers,
  });
}

async function parseJsonObjectBody(
  request: Request,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; response: Response }> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return { ok: false, response: errorJson(400, 'Invalid JSON request body') };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, response: errorJson(400, 'Request body must be a JSON object') };
  }
  return { ok: true, data: raw as Record<string, unknown> };
}

function matchesBudget(priceMinor: number | null, budget: string): boolean {
  switch (budget) {
    case 'under_500':
      return priceMinor !== null && priceMinor < 50_000;
    case '500_1500':
      return priceMinor !== null && priceMinor >= 50_000 && priceMinor <= 150_000;
    case '1500_3000':
      return priceMinor !== null && priceMinor > 150_000 && priceMinor <= 300_000;
    case 'over_3000':
      return priceMinor !== null && priceMinor > 300_000;
    case 'none':
      return priceMinor === null;
    default:
      return true;
  }
}

function matchesSearchQuery(gift: GiftWithMedia, q: string): boolean {
  if (q.length === 0) {
    return true;
  }
  const needle = q.toLowerCase();
  if (gift.title.toLowerCase().includes(needle)) return true;
  if (gift.notes !== null && gift.notes.toLowerCase().includes(needle)) return true;
  if (gift.url !== null && gift.url.toLowerCase().includes(needle)) return true;
  return false;
}

function parsePriceAndCurrencyInput(
  rawPrice: unknown,
  rawCurrency: unknown,
  fallbackCurrency: string,
):
  | { ok: true; priceMinor: number | null; currency: string | null }
  | { ok: false; error: string } {
  let explicitCurrency: string | null = null;
  if (rawCurrency !== undefined && rawCurrency !== null && rawCurrency !== '') {
    if (typeof rawCurrency !== 'string') {
      return { ok: false, error: 'Currency must be a 3-letter ISO code' };
    }
    const normalized = rawCurrency.trim().toUpperCase();
    if (!ISO_CURRENCY_RE.test(normalized)) {
      return { ok: false, error: 'Currency must be a 3-letter ISO 4217 code (e.g. MDL, EUR, USD)' };
    }
    explicitCurrency = normalized;
  }

  if (rawPrice === undefined || rawPrice === null || rawPrice === '') {
    return { ok: true, priceMinor: null, currency: null };
  }

  if (typeof rawPrice === 'number') {
    if (!Number.isFinite(rawPrice) || rawPrice < 0 || rawPrice > MAX_MAJOR_PRICE) {
      return { ok: false, error: 'Price must be a non-negative number' };
    }
    const priceMinor = Math.round(rawPrice * 100);
    if (!Number.isSafeInteger(priceMinor)) {
      return { ok: false, error: 'Price is out of range' };
    }
    return { ok: true, priceMinor, currency: explicitCurrency ?? fallbackCurrency };
  }

  if (typeof rawPrice === 'string') {
    const trimmed = rawPrice.trim();
    if (trimmed.length === 0) {
      return { ok: true, priceMinor: null, currency: null };
    }
    const parsed = parsePriceInput(trimmed, explicitCurrency ?? fallbackCurrency);
    if (parsed === null) {
      return { ok: false, error: 'Invalid price format' };
    }
    return {
      ok: true,
      priceMinor: parsed.priceMinor,
      currency: explicitCurrency ?? parsed.currency,
    };
  }

  return { ok: false, error: 'Price must be a number, string, or null' };
}

function computeClaimedTotals(items: ReadonlyArray<DmGiftView>, defaultCurrency: string): {
  claimedByCurrency: Record<string, number>;
  purchasedByCurrency: Record<string, number>;
  totalByCurrency: Record<string, number>;
  claimedCount: number;
  purchasedCount: number;
} {
  const claimedByCurrency: Record<string, number> = {};
  const purchasedByCurrency: Record<string, number> = {};
  const totalByCurrency: Record<string, number> = {};
  let claimedCount = 0;
  let purchasedCount = 0;

  for (const item of items) {
    const state = item.claim?.state;
    if (state === 'purchased') {
      purchasedCount += 1;
    } else if (state === 'claimed') {
      claimedCount += 1;
    }

    if (item.price_minor !== null) {
      const cur = (item.currency ?? defaultCurrency).toUpperCase();
      totalByCurrency[cur] = (totalByCurrency[cur] ?? 0) + item.price_minor;
      if (state === 'purchased') {
        purchasedByCurrency[cur] = (purchasedByCurrency[cur] ?? 0) + item.price_minor;
      } else if (state === 'claimed') {
        claimedByCurrency[cur] = (claimedByCurrency[cur] ?? 0) + item.price_minor;
      }
    }
  }

  return {
    claimedByCurrency,
    purchasedByCurrency,
    totalByCurrency,
    claimedCount,
    purchasedCount,
  };
}

async function authenticateApiRequest(
  request: Request,
  config: AppConfig,
  repos: Repositories,
  nowMs: number,
): Promise<
  | { ok: true; auth: VerifiedMiniAppAuth; userRow: UserRow; groupSettings: GroupSettingsRow }
  | { ok: false; response: Response }
> {
  const rawInitData = extractInitDataFromRequest(request);
  if (rawInitData === null) {
    return { ok: false, response: errorJson(401, 'Missing Authorization: tma <initData> header') };
  }

  const authRes = await verifyInitData(rawInitData, config, { nowMs });
  if (!authRes.ok) {
    return { ok: false, response: errorJson(authRes.status, authRes.error) };
  }

  const groupSettings = await repos.settings.ensureGroupSettings(
    config.allowedGroupId,
    config.defaultCurrency,
  );

  // Preserve dm_chat_id when authenticated via Mini App (never pass dmChatId: null).
  const userRow = await repos.settings.upsertUser({
    userId: authRes.auth.user.id,
    username: authRes.auth.user.username,
    displayName: authRes.auth.user.displayName,
  });

  return {
    ok: true,
    auth: authRes.auth,
    userRow,
    groupSettings,
  };
}

export async function handleApiRequest(
  request: Request,
  _env: unknown,
  config: AppConfig,
  repos: Repositories,
  deps?: ApiDeps,
): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const fetchFn = deps?.fetchFn ?? fetch;
  const nowMs = (deps?.nowMs ?? Date.now)();

  // Signed photo proxy (uses ?exp=&sig= instead of initData Authorization header)
  const mediaMatch = /^\/api\/media\/([^/]+)$/.exec(pathname);
  if (mediaMatch !== null) {
    return handleMediaProxy(
      request,
      url,
      mediaMatch[1],
      config,
      repos,
      fetchFn,
      nowMs,
    );
  }

  const authCtx = await authenticateApiRequest(request, config, repos, nowMs);
  if (!authCtx.ok) {
    return authCtx.response;
  }

  const { auth, userRow, groupSettings } = authCtx;
  const requesterId = auth.user.id;
  const partnerId = resolvePartnerId(config, requesterId);

  // GET /api/me
  if (pathname === '/api/me') {
    if (request.method !== 'GET') {
      return errorJson(405, 'Method not allowed');
    }
    const users = await repos.settings.listUsers();
    const partnerRow = partnerId !== null
      ? users.find((u) => u.user_id === partnerId) ?? null
      : null;

    return jsonResponse({
      ok: true,
      mode: auth.mode,
      chatType: auth.chatType,
      botUsername: config.botInfo.username,
      miniAppShortName: config.miniAppShortName,
      user: formatUserDto(userRow),
      partner: partnerRow !== null ? formatUserDto(partnerRow) : null,
      users: users.map(formatUserDto),
      settings: formatSettingsDto(
        groupSettings,
        userRow.timezone,
        parseUserLanguage(userRow.prefs_json),
      ),
    });
  }

  // GET /api/settings & PATCH /api/settings
  if (pathname === '/api/settings') {
    if (request.method === 'GET') {
      return jsonResponse({
        ok: true,
        settings: formatSettingsDto(
          groupSettings,
          userRow.timezone,
          parseUserLanguage(userRow.prefs_json),
        ),
      });
    }
    if (request.method === 'PATCH') {
      const parsedBody = await parseJsonObjectBody(request);
      if (!parsedBody.ok) {
        return parsedBody.response;
      }
      const body = parsedBody.data;
      const patch: UpdateGroupSettingsInput = {};

      if ('auto_capture_mode' in body) {
        if (
          typeof body.auto_capture_mode !== 'string' ||
          !VALID_CAPTURE_MODES.has(body.auto_capture_mode as AutoCaptureMode)
        ) {
          return errorJson(400, 'auto_capture_mode must be one of: prompt, auto, off');
        }
        patch.autoCaptureMode = body.auto_capture_mode as AutoCaptureMode;
      }

      if ('photo_prompt' in body) {
        if (typeof body.photo_prompt === 'boolean') {
          patch.photoPrompt = body.photo_prompt ? 1 : 0;
        } else if (body.photo_prompt === 0 || body.photo_prompt === 1) {
          patch.photoPrompt = body.photo_prompt;
        } else {
          return errorJson(400, 'photo_prompt must be a boolean or 0/1');
        }
      }

      if ('default_currency' in body) {
        if (typeof body.default_currency !== 'string') {
          return errorJson(400, 'default_currency must be a 3-letter ISO code');
        }
        const cur = body.default_currency.trim().toUpperCase();
        if (!ISO_CURRENCY_RE.test(cur)) {
          return errorJson(400, 'default_currency must be a 3-letter ISO 4217 code');
        }
        patch.defaultCurrency = cur;
      }

      if ('partner_labels' in body) {
        const rawLabels = body.partner_labels;
        if (
          typeof rawLabels !== 'object' ||
          rawLabels === null ||
          Array.isArray(rawLabels)
        ) {
          return errorJson(400, 'partner_labels must be an object mapping user_id to label');
        }
        const nextLabels: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawLabels)) {
          const uid = parsePositiveInt(k);
          if (uid === null || !config.allowedUserIds.includes(uid)) {
            return errorJson(400, `Invalid partner user ID in partner_labels: ${k}`);
          }
          if (typeof v !== 'string') {
            return errorJson(400, 'Partner label values must be strings');
          }
          const trimmed = v.trim();
          if (trimmed.length > 40) {
            return errorJson(400, 'Partner labels must be 40 characters or fewer');
          }
          if (trimmed.length > 0) {
            nextLabels[String(uid)] = trimmed;
          }
        }
        patch.partnerLabelsJson = JSON.stringify(nextLabels);
      }

      let nextTimezone = userRow.timezone;
      if ('timezone' in body) {
        if (typeof body.timezone !== 'string' || body.timezone.trim().length === 0) {
          return errorJson(400, 'timezone must be a valid IANA timezone string');
        }
        const tz = body.timezone.trim();
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: tz });
        } catch {
          return errorJson(400, `Invalid IANA timezone: "${tz}"`);
        }
        nextTimezone = tz;
      }

      let nextLanguage: AppLanguage | null = null;
      if ('language' in body) {
        if (
          typeof body.language !== 'string' ||
          !VALID_LANGUAGES.has(body.language as AppLanguage)
        ) {
          return errorJson(400, 'language must be one of: en, ro, ru');
        }
        nextLanguage = body.language as AppLanguage;
      }

      const updatedGroupSettings =
        Object.keys(patch).length > 0
          ? await repos.settings.updateGroupSettings(patch)
          : groupSettings;

      let updatedUser =
        nextTimezone !== userRow.timezone
          ? await repos.settings.upsertUser({
              userId: requesterId,
              username: auth.user.username,
              displayName: auth.user.displayName,
              timezone: nextTimezone,
            })
          : userRow;

      if (nextLanguage !== null && nextLanguage !== parseUserLanguage(updatedUser.prefs_json)) {
        const nextPrefs = parsePrefsObject(updatedUser.prefs_json);
        nextPrefs.language = nextLanguage;
        updatedUser = await repos.settings.updateUserPrefs(
          requesterId,
          JSON.stringify(nextPrefs),
        );
      }

      return jsonResponse({
        ok: true,
        settings: formatSettingsDto(
          updatedGroupSettings,
          updatedUser.timezone,
          parseUserLanguage(updatedUser.prefs_json),
        ),
      });
    }
    return errorJson(405, 'Method not allowed');
  }

  // GET /api/gifts & POST /api/gifts
  if (pathname === '/api/gifts') {
    if (request.method === 'GET') {
      const scope = url.searchParams.get('scope') ?? 'gallery';
      if (scope === 'claimed') {
        const claimedItems = await repos.claims.listClaimedByUser(requesterId);
        const serialized = await Promise.all(
          claimedItems.map((gift) =>
            serializeGiftForResponse(
              gift,
              requesterId,
              gift.claim,
              config.webhookSecretToken,
              nowMs,
            ),
          ),
        );
        return jsonResponse({
          ok: true,
          items: serialized,
          total: serialized.length,
          summary: computeClaimedTotals(claimedItems, groupSettings.default_currency),
        });
      }

      if (scope !== 'gallery') {
        return errorJson(400, 'scope must be "gallery" or "claimed"');
      }

      const ownerParam = url.searchParams.get('owner') ?? 'all';
      if (!VALID_OWNERS.has(ownerParam)) {
        return errorJson(400, 'owner must be one of: all, mine, partner, shared');
      }

      let resolvedOwner: ListOwnerFilter = 'all';
      if (ownerParam === 'mine') {
        resolvedOwner = requesterId;
      } else if (ownerParam === 'shared') {
        resolvedOwner = 'shared';
      } else if (ownerParam === 'partner') {
        if (partnerId === null) {
          return jsonResponse({ ok: true, items: [], total: 0 });
        }
        resolvedOwner = partnerId;
      }

      const priorityParam = url.searchParams.get('priority');
      let priority: Priority | null = null;
      if (priorityParam !== null && priorityParam !== '' && priorityParam !== 'all') {
        if (!/^[1-4]$/.test(priorityParam)) {
          return errorJson(400, 'priority must be 1, 2, 3, or 4');
        }
        priority = Number(priorityParam) as Priority;
      }

      const sortParam = (url.searchParams.get('sort') ?? 'priority') as ListSortMode;
      if (!VALID_SORTS.has(sortParam)) {
        return errorJson(400, 'sort must be one of: priority, newest, price_asc, price_desc');
      }

      const budgetParam = url.searchParams.get('budget') ?? 'all';
      if (budgetParam !== 'all' && !VALID_BUDGETS.has(budgetParam)) {
        return errorJson(400, 'Invalid budget filter');
      }

      const searchQuery = (url.searchParams.get('q') ?? '').trim();

      const pageResult = await repos.gifts.listVisibleGifts(requesterId, {
        owner: resolvedOwner,
        priority,
        status: 'active',
        sort: sortParam,
        page: 1,
        pageSize: MAX_GALLERY_ITEMS,
      });

      const filtered = pageResult.items.filter(
        (gift) => matchesBudget(gift.price_minor, budgetParam) && matchesSearchQuery(gift, searchQuery),
      );

      // Server-side spoiler boundary:
      // ClaimsRepository only returns partner/shared/creator-secret gifts and strips partner secret_note;
      // serializeGiftForResponse additionally guarantees requester's own wishlist items NEVER include `claim`.
      const claimByGiftId = new Map<number, GiftClaimRow | null>();
      const shoppable = await repos.claims.listShoppableGifts(requesterId, {
        owner: 'all',
        priority: null,
        sort: 'priority',
        page: 1,
        pageSize: MAX_GALLERY_ITEMS,
      });
      for (const item of shoppable.items) {
        claimByGiftId.set(item.id, item.claim);
      }

      const serialized = await Promise.all(
        filtered.map((gift) =>
          serializeGiftForResponse(
            gift,
            requesterId,
            claimByGiftId.get(gift.id) ?? null,
            config.webhookSecretToken,
            nowMs,
          ),
        ),
      );

      return jsonResponse({
        ok: true,
        items: serialized,
        total: serialized.length,
      });
    }

    if (request.method === 'POST') {
      const parsedBody = await parseJsonObjectBody(request);
      if (!parsedBody.ok) {
        return parsedBody.response;
      }
      const body = parsedBody.data;

      if (typeof body.title !== 'string' || body.title.trim().length === 0) {
        return errorJson(400, 'title is required');
      }
      const title = body.title.trim();
      if (title.length > MAX_TITLE_LENGTH) {
        return errorJson(400, `title must be ${MAX_TITLE_LENGTH} characters or fewer`);
      }

      const ownerRaw = body.owner ?? 'mine';
      if (ownerRaw !== 'mine' && ownerRaw !== 'partner' && ownerRaw !== 'shared') {
        return errorJson(400, 'owner must be one of: mine, partner, shared');
      }

      let visibility: GiftVisibility = 'group';
      if (body.visibility !== undefined) {
        if (body.visibility !== 'group' && body.visibility !== 'secret') {
          return errorJson(400, 'visibility must be "group" or "secret"');
        }
        visibility = body.visibility;
      }
      if (visibility === 'secret' && ownerRaw !== 'partner') {
        return errorJson(400, 'Secret gifts can only be created for your partner');
      }

      let ownerType: OwnerType = 'user';
      let ownerUserId: number | null = requesterId;
      if (ownerRaw === 'shared') {
        ownerType = 'shared';
        ownerUserId = null;
      } else if (ownerRaw === 'partner') {
        if (partnerId === null) {
          return errorJson(400, 'Partner user ID is not configured');
        }
        const partnerRow = await repos.settings.getUserById(partnerId);
        if (partnerRow === null) {
          return errorJson(
            400,
            'Your partner must open the bot or Mini App once before you can add gifts to their list',
          );
        }
        ownerType = 'user';
        ownerUserId = partnerId;
      }

      let priority: Priority = 3;
      if (body.priority !== undefined) {
        if (
          typeof body.priority !== 'number' ||
          !Number.isInteger(body.priority) ||
          body.priority < 1 ||
          body.priority > 4
        ) {
          return errorJson(400, 'priority must be an integer between 1 and 4');
        }
        priority = body.priority as Priority;
      }

      const priceParsed = parsePriceAndCurrencyInput(
        body.price,
        body.currency,
        groupSettings.default_currency,
      );
      if (!priceParsed.ok) {
        return errorJson(400, priceParsed.error);
      }

      let giftUrl: string | null = null;
      let normalizedUrl: string | null = null;
      if (body.url !== undefined && body.url !== null && body.url !== '') {
        if (typeof body.url !== 'string') {
          return errorJson(400, 'url must be a string');
        }
        const trimmedUrl = body.url.trim();
        if (trimmedUrl.length > 0) {
          const norm = normalizeUrl(trimmedUrl);
          if (norm === null) {
            return errorJson(400, 'url must be a valid http:// or https:// URL');
          }
          giftUrl = trimmedUrl;
          normalizedUrl = norm;
        }
      }

      let notes: string | null = null;
      if (body.notes !== undefined && body.notes !== null && body.notes !== '') {
        if (typeof body.notes !== 'string') {
          return errorJson(400, 'notes must be a string');
        }
        const trimmedNotes = body.notes.trim();
        if (trimmedNotes.length > MAX_NOTES_LENGTH) {
          return errorJson(400, `notes must be ${MAX_NOTES_LENGTH} characters or fewer`);
        }
        notes = trimmedNotes.length > 0 ? trimmedNotes : null;
      }

      let initialMedia: NewGiftMediaInput[] = [];
      if (body.photos !== undefined) {
        const parsedPhotos = await parseUploadedPhotos(body.photos);
        if (!parsedPhotos.ok) {
          return errorJson(400, parsedPhotos.error);
        }
        initialMedia = parsedPhotos.media;
      }

      if (initialMedia.length === 0 && giftUrl !== null) {
        const previewImageUrl = await extractLinkPreviewImage(giftUrl, fetchFn);
        if (previewImageUrl !== null) {
          initialMedia = [buildExternalMediaInput(previewImageUrl)];
        }
      }
      const mediaArg = initialMedia.length > 0 ? initialMedia : undefined;

      const gift =
        visibility === 'secret'
          ? await repos.gifts.createSecretGift({
              ownerType,
              ownerUserId,
              addedByUserId: requesterId,
              title,
              notes,
              priority,
              priceMinor: priceParsed.priceMinor,
              currency: priceParsed.currency,
              url: giftUrl,
              normalizedUrl,
              media: mediaArg,
            })
          : (
              await repos.gifts.createGroupGift({
                ownerType,
                ownerUserId,
                addedByUserId: requesterId,
                title,
                notes,
                priority,
                priceMinor: priceParsed.priceMinor,
                currency: priceParsed.currency,
                url: giftUrl,
                normalizedUrl,
                media: mediaArg,
              })
            ).gift;

      if (gift.visibility === 'group') {
        try {
          const users = await repos.settings.listUsers();
          await notifyGroupGiftAdded({
            config,
            groupId: groupSettings.active_group_id,
            gift,
            addedByUser: userRow,
            users,
            defaultCurrency: groupSettings.default_currency,
            partnerLabelsJson: groupSettings.partner_labels_json,
            fetchFn,
          });
        } catch (err) {
          console.warn('[giftbot] Failed to notify group about newly added gift:', err);
        }
      }

      const dto = await serializeGiftForResponse(
        gift,
        requesterId,
        null,
        config.webhookSecretToken,
        nowMs,
      );
      return jsonResponse({ ok: true, gift: dto }, 201);
    }

    return errorJson(405, 'Method not allowed');
  }

  // Gift-specific routes: /api/gifts/:id, /api/gifts/:id/claim, /api/gifts/:id/given
  const giftActionMatch = /^\/api\/gifts\/([^/]+)(?:\/(claim|given))?$/.exec(pathname);
  if (giftActionMatch !== null) {
    const giftId = parsePositiveInt(giftActionMatch[1]);
    if (giftId === null) {
      return errorJson(400, 'Invalid gift ID');
    }
    const action = giftActionMatch[2] ?? null;

    if (action === 'claim') {
      if (request.method === 'DELETE') {
        const existing = await repos.claims.getDmGiftById(requesterId, giftId);
        if (existing === null) {
          return errorJson(403, 'Gift not found or cannot be claimed');
        }
        if (existing.status !== 'active') {
          return errorJson(409, 'This gift is no longer active');
        }
        if (existing.claim !== null && existing.claim.claimed_by_user_id !== requesterId) {
          return errorJson(409, 'This gift is already claimed by your partner');
        }
        await repos.claims.releaseClaim(requesterId, giftId);
        const reloaded = await repos.claims.getDmGiftById(requesterId, giftId);
        if (reloaded === null) {
          return errorJson(404, 'Gift not found');
        }
        return jsonResponse({
          ok: true,
          gift: await serializeGiftForResponse(
            reloaded,
            requesterId,
            reloaded.claim,
            config.webhookSecretToken,
            nowMs,
          ),
        });
      }

      if (request.method === 'POST') {
        const parsedBody = await parseJsonObjectBody(request);
        if (!parsedBody.ok) {
          return parsedBody.response;
        }
        const body = parsedBody.data;
        const claimAction = body.action;

        if (claimAction === 'claim') {
          const result = await repos.claims.claimGift(requesterId, giftId);
          if (!result.ok) {
            const status = result.reason === 'not_found_or_forbidden' ? 403 : 409;
            return errorJson(
              status,
              result.reason === 'already_claimed_by_other'
                ? 'Already claimed by your partner'
                : result.reason === 'not_active'
                  ? 'This gift is no longer active'
                  : 'Gift not found or cannot be claimed',
            );
          }
          return jsonResponse({
            ok: true,
            gift: await serializeGiftForResponse(
              result.gift,
              requesterId,
              result.gift.claim,
              config.webhookSecretToken,
              nowMs,
            ),
          });
        }

        if (claimAction === 'purchase') {
          const result = await repos.claims.markPurchased(requesterId, giftId);
          if (!result.ok) {
            const status = result.reason === 'not_found_or_forbidden' ? 403 : 409;
            return errorJson(
              status,
              result.reason === 'already_claimed_by_other'
                ? 'Already claimed by your partner'
                : result.reason === 'not_active'
                  ? 'This gift is no longer active'
                  : 'Gift not found or cannot be marked purchased',
            );
          }
          return jsonResponse({
            ok: true,
            gift: await serializeGiftForResponse(
              result.gift,
              requesterId,
              result.gift.claim,
              config.webhookSecretToken,
              nowMs,
            ),
          });
        }

        if (claimAction === 'release') {
          const existing = await repos.claims.getDmGiftById(requesterId, giftId);
          if (existing === null) {
            return errorJson(403, 'Gift not found or cannot be released');
          }
          if (existing.status !== 'active') {
            return errorJson(409, 'This gift is no longer active');
          }
          if (existing.claim !== null && existing.claim.claimed_by_user_id !== requesterId) {
            return errorJson(409, 'This gift is claimed by your partner');
          }
          await repos.claims.releaseClaim(requesterId, giftId);
          const reloaded = await repos.claims.getDmGiftById(requesterId, giftId);
          if (reloaded === null) {
            return errorJson(404, 'Gift not found');
          }
          return jsonResponse({
            ok: true,
            gift: await serializeGiftForResponse(
              reloaded,
              requesterId,
              reloaded.claim,
              config.webhookSecretToken,
              nowMs,
            ),
          });
        }

        if (claimAction === 'note') {
          const rawNote = body.secretNote;
          let normalizedNote: string | null = null;
          if (rawNote !== undefined && rawNote !== null) {
            if (typeof rawNote !== 'string') {
              return errorJson(400, 'secretNote must be a string or null');
            }
            const trimmed = rawNote.trim();
            if (trimmed.length > MAX_SECRET_NOTE_LENGTH) {
              return errorJson(
                400,
                `secretNote must be ${MAX_SECRET_NOTE_LENGTH} characters or fewer`,
              );
            }
            normalizedNote = trimmed.length > 0 ? trimmed : null;
          }

          const existing = await repos.claims.getDmGiftById(requesterId, giftId);
          if (existing === null) {
            return errorJson(403, 'Gift not found or forbidden');
          }
          if (existing.status !== 'active') {
            return errorJson(409, 'This gift is no longer active');
          }
          if (existing.claim === null) {
            return errorJson(409, 'Claim this gift first before saving a secret note');
          }
          if (existing.claim.claimed_by_user_id !== requesterId) {
            return errorJson(409, 'This gift is claimed by your partner');
          }

          await repos.claims.setSecretNote(requesterId, giftId, normalizedNote);
          const reloaded = await repos.claims.getDmGiftById(requesterId, giftId);
          if (reloaded === null) {
            return errorJson(404, 'Gift not found');
          }
          return jsonResponse({
            ok: true,
            gift: await serializeGiftForResponse(
              reloaded,
              requesterId,
              reloaded.claim,
              config.webhookSecretToken,
              nowMs,
            ),
          });
        }

        return errorJson(400, 'action must be one of: claim, purchase, release, note');
      }

      return errorJson(405, 'Method not allowed');
    }

    if (action === 'given') {
      if (request.method !== 'POST') {
        return errorJson(405, 'Method not allowed');
      }

      let reactionNote: string | null = null;
      const contentType = request.headers.get('content-type') ?? '';
      if (contentType.includes('application/json')) {
        const parsedBody = await parseJsonObjectBody(request);
        if (!parsedBody.ok) {
          return parsedBody.response;
        }
        const rawReaction = parsedBody.data.reactionNote;
        if (rawReaction !== undefined && rawReaction !== null) {
          if (typeof rawReaction !== 'string') {
            return errorJson(400, 'reactionNote must be a string or null');
          }
          const trimmed = rawReaction.trim();
          if (trimmed.length > MAX_REACTION_NOTE_LENGTH) {
            return errorJson(
              400,
              `reactionNote must be ${MAX_REACTION_NOTE_LENGTH} characters or fewer`,
            );
          }
          reactionNote = trimmed.length > 0 ? trimmed : null;
        }
      }

      // Explicitly pass reactionNote (default null); NEVER reads or copies secret_note.
      const givenGift = await repos.claims.markGiven(requesterId, giftId, reactionNote);
      if (givenGift === null) {
        const existing = await repos.claims.getDmGiftById(requesterId, giftId);
        if (existing !== null && existing.status !== 'active') {
          return errorJson(409, 'This gift is already marked as given or archived');
        }
        return errorJson(403, 'Gift not found or cannot be marked as given');
      }

      return jsonResponse({
        ok: true,
        gift: await serializeGiftForResponse(
          givenGift,
          requesterId,
          givenGift.claim,
          config.webhookSecretToken,
          nowMs,
        ),
      });
    }

    // /api/gifts/:id (GET, PATCH, DELETE)
    if (request.method === 'GET') {
      const gift = await repos.gifts.getVisibleGiftById(requesterId, giftId);
      if (gift === null) {
        return errorJson(404, 'Gift not found');
      }
      let claim: GiftClaimRow | null = null;
      if (!isOwnGift(gift, requesterId)) {
        const dmGift = await repos.claims.getDmGiftById(requesterId, giftId);
        claim = dmGift?.claim ?? null;
      }
      return jsonResponse({
        ok: true,
        gift: await serializeGiftForResponse(
          gift,
          requesterId,
          claim,
          config.webhookSecretToken,
          nowMs,
        ),
      });
    }

    if (request.method === 'PATCH') {
      const parsedBody = await parseJsonObjectBody(request);
      if (!parsedBody.ok) {
        return parsedBody.response;
      }
      const existing = await repos.gifts.getVisibleGiftById(requesterId, giftId);
      if (existing === null) {
        return errorJson(404, 'Gift not found');
      }

      const body = parsedBody.data;
      const patch: UpdateGroupGiftInput = {};

      if ('title' in body) {
        if (typeof body.title !== 'string' || body.title.trim().length === 0) {
          return errorJson(400, 'title cannot be empty');
        }
        const trimmed = body.title.trim();
        if (trimmed.length > MAX_TITLE_LENGTH) {
          return errorJson(400, `title must be ${MAX_TITLE_LENGTH} characters or fewer`);
        }
        patch.title = trimmed;
      }

      if ('owner' in body) {
        const ownerRaw = body.owner;
        if (existing.visibility === 'secret' && ownerRaw !== 'partner') {
          return errorJson(400, 'Secret gifts must remain assigned to your partner');
        }
        if (ownerRaw === 'shared') {
          patch.ownerType = 'shared';
          patch.ownerUserId = null;
        } else if (ownerRaw === 'mine') {
          patch.ownerType = 'user';
          patch.ownerUserId = requesterId;
        } else if (ownerRaw === 'partner') {
          if (partnerId === null) {
            return errorJson(400, 'Partner user ID is not configured');
          }
          const partnerRow = await repos.settings.getUserById(partnerId);
          if (partnerRow === null) {
            return errorJson(
              400,
              'Your partner must open the bot or Mini App once before assigning gifts to them',
            );
          }
          patch.ownerType = 'user';
          patch.ownerUserId = partnerId;
        } else {
          return errorJson(400, 'owner must be one of: mine, partner, shared');
        }
      }

      if ('priority' in body) {
        if (
          typeof body.priority !== 'number' ||
          !Number.isInteger(body.priority) ||
          body.priority < 1 ||
          body.priority > 4
        ) {
          return errorJson(400, 'priority must be an integer between 1 and 4');
        }
        patch.priority = body.priority as Priority;
      }

      if ('price' in body || 'currency' in body) {
        if ('price' in body) {
          const priceParsed = parsePriceAndCurrencyInput(
            body.price,
            body.currency,
            groupSettings.default_currency,
          );
          if (!priceParsed.ok) {
            return errorJson(400, priceParsed.error);
          }
          patch.priceMinor = priceParsed.priceMinor;
          patch.currency = priceParsed.currency;
        } else if ('currency' in body) {
          if (body.currency === null || body.currency === '') {
            patch.currency = null;
          } else if (typeof body.currency === 'string') {
            const cur = body.currency.trim().toUpperCase();
            if (!ISO_CURRENCY_RE.test(cur)) {
              return errorJson(400, 'currency must be a 3-letter ISO 4217 code');
            }
            patch.currency = cur;
          } else {
            return errorJson(400, 'currency must be a string or null');
          }
        }
      }

      if ('url' in body) {
        if (body.url === null || body.url === '') {
          patch.url = null;
          patch.normalizedUrl = null;
        } else if (typeof body.url === 'string') {
          const trimmedUrl = body.url.trim();
          if (trimmedUrl.length === 0) {
            patch.url = null;
            patch.normalizedUrl = null;
          } else {
            const norm = normalizeUrl(trimmedUrl);
            if (norm === null) {
              return errorJson(400, 'url must be a valid http:// or https:// URL');
            }
            patch.url = trimmedUrl;
            patch.normalizedUrl = norm;
          }
        } else {
          return errorJson(400, 'url must be a string or null');
        }
      }

      if ('notes' in body) {
        if (body.notes === null || body.notes === '') {
          patch.notes = null;
        } else if (typeof body.notes === 'string') {
          const trimmedNotes = body.notes.trim();
          if (trimmedNotes.length > MAX_NOTES_LENGTH) {
            return errorJson(400, `notes must be ${MAX_NOTES_LENGTH} characters or fewer`);
          }
          patch.notes = trimmedNotes.length > 0 ? trimmedNotes : null;
        } else {
          return errorJson(400, 'notes must be a string or null');
        }
      }

      let removeMediaIds: number[] = [];
      if ('removeMediaIds' in body && body.removeMediaIds !== undefined) {
        if (!Array.isArray(body.removeMediaIds) || body.removeMediaIds.length > 20) {
          return errorJson(400, 'removeMediaIds must be an array of at most 20 media IDs');
        }
        const validatedIds: number[] = [];
        for (const rawId of body.removeMediaIds) {
          if (typeof rawId !== 'number' || !Number.isSafeInteger(rawId) || rawId <= 0) {
            return errorJson(400, 'Each removeMediaIds entry must be a positive integer');
          }
          validatedIds.push(rawId);
        }
        removeMediaIds = validatedIds;
      }

      let addPhotos: NewGiftMediaInput[] = [];
      if ('addPhotos' in body && body.addPhotos !== undefined) {
        const parsedPhotos = await parseUploadedPhotos(body.addPhotos);
        if (!parsedPhotos.ok) {
          return errorJson(400, parsedPhotos.error);
        }
        addPhotos = parsedPhotos.media;
      }

      const removeSet = new Set(removeMediaIds);
      const remainingPhotoCount = existing.media.filter(
        (m) => m.media_type === 'photo' && !removeSet.has(m.id),
      ).length;
      if (remainingPhotoCount + addPhotos.length > MAX_UPLOAD_PHOTOS) {
        return errorJson(400, `Maximum ${MAX_UPLOAD_PHOTOS} photos allowed per gift`);
      }

      let updated = await repos.gifts.updateVisibleGift(requesterId, giftId, patch);
      if (updated === null) {
        return errorJson(404, 'Gift not found');
      }

      if (removeMediaIds.length > 0) {
        await repos.gifts.deleteVisibleMedia(requesterId, giftId, removeMediaIds);
      }

      if (addPhotos.length > 0) {
        await repos.gifts.attachVisibleMedia(requesterId, giftId, addPhotos);
      } else if (
        patch.url !== undefined &&
        patch.url !== null &&
        patch.url !== existing.url &&
        remainingPhotoCount === 0
      ) {
        const previewImageUrl = await extractLinkPreviewImage(patch.url, fetchFn);
        if (previewImageUrl !== null) {
          await repos.gifts.attachVisibleMedia(requesterId, giftId, [
            buildExternalMediaInput(previewImageUrl),
          ]);
        }
      }

      if (removeMediaIds.length > 0 || addPhotos.length > 0 || patch.url !== undefined) {
        const reloaded = await repos.gifts.getVisibleGiftById(requesterId, giftId);
        if (reloaded !== null) {
          updated = reloaded;
        }
      }

      let claim: GiftClaimRow | null = null;
      if (!isOwnGift(updated, requesterId)) {
        const dmGift = await repos.claims.getDmGiftById(requesterId, giftId);
        claim = dmGift?.claim ?? null;
      }

      return jsonResponse({
        ok: true,
        gift: await serializeGiftForResponse(
          updated,
          requesterId,
          claim,
          config.webhookSecretToken,
          nowMs,
        ),
      });
    }

    if (request.method === 'DELETE') {
      const deleted = await repos.gifts.deleteVisibleGift(requesterId, giftId);
      if (!deleted) {
        return errorJson(404, 'Gift not found');
      }
      return jsonResponse({ ok: true, id: giftId });
    }

    return errorJson(405, 'Method not allowed');
  }

  return errorJson(404, 'API endpoint not found');
}
