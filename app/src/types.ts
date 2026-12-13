export type Priority = 1 | 2 | 3 | 4;
export type OwnerType = 'user' | 'shared';
export type GiftStatus = 'active' | 'gifted' | 'archived';
export type ClaimState = 'claimed' | 'purchased';
export type AutoCaptureMode = 'off' | 'prompt' | 'auto';
export type AppLanguage = 'en' | 'ro' | 'ru';
export type MiniAppMode = 'unified' | 'dm' | 'group';
export type GiftVisibility = 'group' | 'secret';

export type OwnerFilter = 'all' | 'mine' | 'partner' | 'shared';
export type SortMode = 'priority' | 'price_asc' | 'price_desc' | 'newest';

export interface MediaItem {
  id: number;
  media_type: 'photo' | 'document' | 'video';
  position: number;
  url: string;
}

export interface GiftClaim {
  claimed_by_user_id: number;
  state: ClaimState;
  secret_note: string | null;
  claimed_at: string;
  purchased_at: string | null;
}

export interface GiftItem {
  id: number;
  visibility: GiftVisibility;
  owner_type: OwnerType;
  owner_user_id: number | null;
  added_by_user_id: number;
  title: string;
  notes: string | null;
  priority: Priority;
  price_minor: number | null;
  currency: string | null;
  url: string | null;
  status: GiftStatus;
  created_at: string;
  updated_at: string;
  gifted_at: string | null;
  media: MediaItem[];
  canClaim: boolean;
  claim?: GiftClaim | null;
}

export interface UserInfo {
  user_id: number;
  username: string | null;
  display_name: string;
  timezone: string;
  dm_connected: boolean;
}

export interface AppSettings {
  default_currency: string;
  auto_capture_mode: AutoCaptureMode;
  photo_prompt: boolean;
  partner_labels: Record<string, string>;
  timezone: string;
  language: AppLanguage;
}

export interface MeResponse {
  ok: true;
  mode: MiniAppMode;
  chatType: string | null;
  botUsername: string;
  miniAppShortName: string;
  user: UserInfo;
  partner: UserInfo | null;
  users: UserInfo[];
  settings: AppSettings;
}

export interface ClaimedSummary {
  claimedByCurrency: Record<string, number>;
  purchasedByCurrency: Record<string, number>;
  totalByCurrency: Record<string, number>;
  claimedCount: number;
  purchasedCount: number;
}

export interface GiftsResponse {
  ok: true;
  items: GiftItem[];
  total: number;
  summary?: ClaimedSummary;
}

export interface GiftResponse {
  ok: true;
  gift: GiftItem;
}

export interface SettingsResponse {
  ok: true;
  settings: AppSettings;
}
