import { getInitData } from './telegram.ts';
import type {
  AppSettings,
  GiftItem,
  GiftResponse,
  GiftsResponse,
  GiftVisibility,
  MeResponse,
  OwnerFilter,
  Priority,
  SettingsResponse,
  SortMode,
} from './types.ts';

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const initData = getInitData();
  const headers = new Headers(init?.headers);
  if (initData.length > 0) {
    headers.set('Authorization', `tma ${initData}`);
  }
  if (init?.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  const response = await fetch(path, {
    ...init,
    headers,
  });

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (err) {
    throw new ApiError(
      response.status,
      `Server returned non-JSON response (HTTP ${response.status})`,
    );
  }

  if (!response.ok) {
    const errMsg =
      typeof payload === 'object' &&
      payload !== null &&
      'error' in payload &&
      typeof (payload as { error: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : `Request failed (HTTP ${response.status})`;
    throw new ApiError(response.status, errMsg);
  }

  return payload as T;
}

export function fetchMe(): Promise<MeResponse> {
  return requestJson<MeResponse>('/api/me');
}

export interface GalleryFilters {
  owner: OwnerFilter;
  priority: Priority | null;
  q: string;
  sort: SortMode;
}

export function fetchGifts(filters: GalleryFilters): Promise<GiftsResponse> {
  const params = new URLSearchParams();
  params.set('scope', 'gallery');
  params.set('owner', filters.owner);
  if (filters.priority !== null) {
    params.set('priority', String(filters.priority));
  }
  if (filters.q.trim().length > 0) {
    params.set('q', filters.q.trim());
  }
  params.set('sort', filters.sort);
  return requestJson<GiftsResponse>(`/api/gifts?${params.toString()}`);
}

export function fetchClaimedGifts(): Promise<GiftsResponse> {
  return requestJson<GiftsResponse>('/api/gifts?scope=claimed');
}

export function fetchGiftById(giftId: number): Promise<GiftItem> {
  return requestJson<GiftResponse>(`/api/gifts/${giftId}`).then((r) => r.gift);
}

export interface CreateGiftPayload {
  title: string;
  owner: 'mine' | 'partner' | 'shared';
  visibility?: GiftVisibility;
  priority: Priority;
  price: string | number | null;
  currency: string | null;
  url: string | null;
  notes: string | null;
  photos?: string[];
}

export function createGift(payload: CreateGiftPayload): Promise<GiftItem> {
  return requestJson<GiftResponse>('/api/gifts', {
    method: 'POST',
    body: JSON.stringify(payload),
  }).then((r) => r.gift);
}

export interface UpdateGiftPayload {
  title?: string;
  owner?: 'mine' | 'partner' | 'shared';
  priority?: Priority;
  price?: string | number | null;
  currency?: string | null;
  url?: string | null;
  notes?: string | null;
  addPhotos?: string[];
  removeMediaIds?: number[];
}

export function updateGift(
  giftId: number,
  payload: UpdateGiftPayload,
): Promise<GiftItem> {
  return requestJson<GiftResponse>(`/api/gifts/${giftId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  }).then((r) => r.gift);
}

export function deleteGift(giftId: number): Promise<{ ok: true; id: number }> {
  return requestJson<{ ok: true; id: number }>(`/api/gifts/${giftId}`, {
    method: 'DELETE',
  });
}

export function mutateGiftClaim(
  giftId: number,
  payload:
    | { action: 'claim' | 'purchase' | 'release' }
    | { action: 'note'; secretNote: string | null },
): Promise<GiftItem> {
  return requestJson<GiftResponse>(`/api/gifts/${giftId}/claim`, {
    method: 'POST',
    body: JSON.stringify(payload),
  }).then((r) => r.gift);
}

export function markGiftGiven(
  giftId: number,
  reactionNote?: string | null,
): Promise<GiftItem> {
  return requestJson<GiftResponse>(`/api/gifts/${giftId}/given`, {
    method: 'POST',
    body: JSON.stringify({ reactionNote: reactionNote ?? null }),
  }).then((r) => r.gift);
}

export interface UpdateSettingsPayload {
  auto_capture_mode?: AppSettings['auto_capture_mode'];
  photo_prompt?: boolean;
  default_currency?: string;
  partner_labels?: Record<string, string>;
  timezone?: string;
  language?: AppSettings['language'];
}

export function updateSettings(
  payload: UpdateSettingsPayload,
): Promise<AppSettings> {
  return requestJson<SettingsResponse>('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  }).then((r) => r.settings);
}
