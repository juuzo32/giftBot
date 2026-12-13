import type { Bot, Context } from 'grammy';
import type { BotFullInfo } from 'grammy/types';

// ---------------------------------------------------------------------------
// Cloudflare Worker Environment & Parsed Application Configuration
// ---------------------------------------------------------------------------

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  TELEGRAM_BOT_TOKEN: string;
  WEBHOOK_SECRET_TOKEN: string;
  ALLOWED_GROUP_ID: string;
  ALLOWED_USER_IDS: string;
  BOT_INFO_JSON: string;
  DEFAULT_CURRENCY?: string;
  DEFAULT_TIMEZONE?: string;
  MINI_APP_URL?: string;
  MINI_APP_SHORT_NAME?: string;
}

export interface AppConfig {
  telegramBotToken: string;
  webhookSecretToken: string;
  allowedGroupId: number;
  allowedUserIds: readonly [number, number];
  botInfo: BotFullInfo;
  defaultCurrency: string;
  defaultTimezone: string;
  miniAppUrl: string;
  miniAppShortName: string;
}

// ---------------------------------------------------------------------------
// Domain Enums & Primitives
// ---------------------------------------------------------------------------

/** 1 = Must-Have (P1), 2 = High (P2), 3 = Medium (P3), 4 = Low / Someday (P4). */
export type Priority = 1 | 2 | 3 | 4;

export type GiftVisibility = 'group' | 'secret';
export type OwnerType = 'user' | 'shared';
export type GiftStatus = 'active' | 'gifted' | 'archived';
export type UrlMetaStatus = 'none' | 'ok' | 'failed';
export type MediaType = 'photo' | 'document' | 'video';
export type GiftMessageRole = 'source' | 'bot_card';
export type ClaimState = 'claimed' | 'purchased';
export type AutoCaptureMode = 'off' | 'prompt' | 'auto';
export type AppLanguage = 'en' | 'ro' | 'ru';

export type ListSortMode = 'priority' | 'newest' | 'price_asc' | 'price_desc';
export type ListOwnerFilter = 'all' | 'shared' | number;
export type ShopOwnerFilter = 'all' | 'partner' | 'shared';

export type EditableGiftField = 'title' | 'price' | 'notes' | 'url';
export type SecretEditField = 'secret_note';

// ---------------------------------------------------------------------------
// Database Row Shapes (1:1 with migrations/0001_initial.sql)
// ---------------------------------------------------------------------------

export interface UserRow {
  user_id: number;
  username: string | null;
  display_name: string;
  dm_chat_id: number | null;
  timezone: string;
  prefs_json: string;
  created_at: string;
}

export interface GroupSettingsRow {
  id: 1;
  active_group_id: number;
  active_panel_message_id: number | null;
  default_currency: string;
  auto_capture_mode: AutoCaptureMode;
  photo_prompt: 0 | 1;
  partner_labels_json: string;
  updated_at: string;
}

export interface GiftRow {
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
  normalized_url: string | null;
  url_meta_status: UrlMetaStatus;
  source_chat_id: number | null;
  source_message_id: number | null;
  media_group_id: string | null;
  status: GiftStatus;
  gifted_by_user_id: number | null;
  gifted_occasion_tag_id: number | null;
  reaction_note: string | null;
  created_at: string;
  updated_at: string;
  gifted_at: string | null;
}

export interface GiftMediaRow {
  id: number;
  gift_id: number;
  file_id: string;
  file_unique_id: string;
  media_type: MediaType;
  position: number;
}

export interface GiftMessageRow {
  chat_id: number;
  message_id: number;
  gift_id: number;
  role: GiftMessageRole;
  created_at: string;
}

export interface GiftClaimRow {
  gift_id: number;
  claimed_by_user_id: number;
  state: ClaimState;
  secret_note: string | null;
  claimed_at: string;
  purchased_at: string | null;
}

export interface BotSessionRow {
  session_key: string;
  state_json: string;
  expires_at: string;
}

export interface EphemeralMessageRow {
  chat_id: number;
  message_id: number;
  delete_after: string;
}

// ---------------------------------------------------------------------------
// Composite Views & Session Payloads
// ---------------------------------------------------------------------------

export interface GiftWithMedia extends GiftRow {
  media: GiftMediaRow[];
}

/**
 * DM-only view of a gift paired with its optional secret claim record.
 * Must ONLY ever be constructed by ClaimsRepository after enforcing partner
 * visibility rules so a user never sees claims on their own wishlist.
 */
export interface DmGiftView extends GiftWithMedia {
  claim: GiftClaimRow | null;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ListFilterState {
  owner: ListOwnerFilter;
  priority: Priority | null;
  sort: ListSortMode;
  page: number;
}

export interface ShopFilterState {
  owner: ShopOwnerFilter;
  priority: Priority | null;
  sort: ListSortMode;
  page: number;
}

export interface ForceReplyEditSession {
  kind: 'gift_edit' | 'secret_note';
  chatId: number;
  userId: number;
  giftId: number;
  field: EditableGiftField | SecretEditField;
  promptMessageId: number;
  cardChatId: number;
  cardMessageId: number;
}

export interface NewGiftMediaInput {
  fileId: string;
  fileUniqueId: string;
  mediaType: MediaType;
  position?: number;
}

export interface PendingCaptureSession {
  kind: 'pending_capture';
  chatId: number;
  userId: number;
  sourceMessageId: number;
  title: string;
  isUrlDerivedTitle?: boolean;
  notes: string | null;
  url: string | null;
  normalizedUrl: string | null;
  priceMinor: number | null;
  currency: string | null;
  media: NewGiftMediaInput[];
  mediaGroupId: string | null;
}

export type BotSessionPayload = ForceReplyEditSession | PendingCaptureSession;

// ---------------------------------------------------------------------------
// Repository Inputs, Results & Interfaces
// ---------------------------------------------------------------------------

export interface UpsertUserInput {
  userId: number;
  username?: string | null;
  displayName: string;
  dmChatId?: number | null;
  timezone?: string;
}

export interface UpdateGroupSettingsInput {
  defaultCurrency?: string;
  autoCaptureMode?: AutoCaptureMode;
  photoPrompt?: 0 | 1;
  partnerLabelsJson?: string;
}

export interface CreateGroupGiftInput {
  ownerType: OwnerType;
  ownerUserId: number | null;
  addedByUserId: number;
  title: string;
  notes?: string | null;
  priority?: Priority;
  priceMinor?: number | null;
  currency?: string | null;
  url?: string | null;
  normalizedUrl?: string | null;
  sourceChatId?: number | null;
  sourceMessageId?: number | null;
  mediaGroupId?: string | null;
  media?: ReadonlyArray<NewGiftMediaInput>;
}

export interface CreateSecretGiftInput {
  ownerType: OwnerType;
  ownerUserId: number | null;
  addedByUserId: number;
  title: string;
  notes?: string | null;
  priority?: Priority;
  priceMinor?: number | null;
  currency?: string | null;
  url?: string | null;
  normalizedUrl?: string | null;
  media?: ReadonlyArray<NewGiftMediaInput>;
}

export interface CreateGroupGiftResult {
  gift: GiftWithMedia;
  /** True if this call created a new gift row; false if coalesced into an existing media_group_id. */
  created: boolean;
}

export interface ListGroupGiftsQuery {
  owner?: ListOwnerFilter;
  priority?: Priority | null;
  status?: GiftStatus;
  sort?: ListSortMode;
  page?: number;
  pageSize?: number;
}

export interface UpdateGroupGiftInput {
  ownerType?: OwnerType;
  ownerUserId?: number | null;
  title?: string;
  notes?: string | null;
  priority?: Priority;
  priceMinor?: number | null;
  currency?: string | null;
  url?: string | null;
  normalizedUrl?: string | null;
}

export interface ListShoppableGiftsQuery {
  owner?: ShopOwnerFilter;
  priority?: Priority | null;
  sort?: ListSortMode;
  page?: number;
  pageSize?: number;
}

export type ClaimMutationFailureReason =
  | 'not_found_or_forbidden'
  | 'not_active'
  | 'already_claimed_by_other';

export type ClaimMutationResult =
  | { ok: true; gift: DmGiftView }
  | { ok: false; reason: ClaimMutationFailureReason };

export interface SettingsRepository {
  ensureGroupSettings(seedGroupId: number, defaultCurrency: string): Promise<GroupSettingsRow>;
  getGroupSettings(): Promise<GroupSettingsRow | null>;
  updateGroupSettings(patch: UpdateGroupSettingsInput): Promise<GroupSettingsRow>;
  setActivePanelMessageId(messageId: number | null): Promise<void>;
  migrateGroupId(oldGroupId: number, newGroupId: number): Promise<void>;
  upsertUser(input: UpsertUserInput): Promise<UserRow>;
  updateUserPrefs(userId: number, prefsJson: string): Promise<UserRow>;
  getUserById(userId: number): Promise<UserRow | null>;
  listUsers(): Promise<UserRow[]>;
  getPartner(userId: number): Promise<UserRow | null>;
}

export interface EphemeralRepository {
  schedule(chatId: number, messageId: number, ttlSeconds: number): Promise<void>;
  cancel(chatId: number, messageId: number): Promise<void>;
  listExpired(limit?: number): Promise<EphemeralMessageRow[]>;
  remove(chatId: number, messageId: number): Promise<void>;
}

export interface SessionsRepository {
  get<T = unknown>(sessionKey: string): Promise<T | null>;
  set<T>(sessionKey: string, payload: T, ttlSeconds: number): Promise<void>;
  delete(sessionKey: string): Promise<void>;
  purgeExpired(): Promise<number>;
}

/**
 * Gift repository (group-visible + requester-scoped secret ideas).
 * INVARIANT: Implementations MUST NEVER join or read `gift_claims`.
 * Group methods restrict reads/updates/deletes to `visibility = 'group'`.
 * Requester-scoped `*Visible*` methods enforce:
 *   visibility = 'group' OR (visibility = 'secret' AND added_by_user_id = :requester).
 */
export interface GiftsRepository {
  createGroupGift(input: CreateGroupGiftInput): Promise<CreateGroupGiftResult>;
  createSecretGift(input: CreateSecretGiftInput): Promise<GiftWithMedia>;
  getGroupGiftById(giftId: number): Promise<GiftWithMedia | null>;
  getVisibleGiftById(requesterUserId: number, giftId: number): Promise<GiftWithMedia | null>;
  listGroupGifts(query?: ListGroupGiftsQuery): Promise<PaginatedResult<GiftWithMedia>>;
  listVisibleGifts(
    requesterUserId: number,
    query?: ListGroupGiftsQuery,
  ): Promise<PaginatedResult<GiftWithMedia>>;
  updateGroupGift(giftId: number, patch: UpdateGroupGiftInput): Promise<GiftWithMedia | null>;
  updateVisibleGift(
    requesterUserId: number,
    giftId: number,
    patch: UpdateGroupGiftInput,
  ): Promise<GiftWithMedia | null>;
  deleteGroupGift(giftId: number): Promise<boolean>;
  deleteVisibleGift(requesterUserId: number, giftId: number): Promise<boolean>;
  attachMedia(giftId: number, media: ReadonlyArray<NewGiftMediaInput>): Promise<GiftMediaRow[]>;
  attachVisibleMedia(
    requesterUserId: number,
    giftId: number,
    media: ReadonlyArray<NewGiftMediaInput>,
  ): Promise<GiftMediaRow[]>;
  deleteVisibleMedia(
    requesterUserId: number,
    giftId: number,
    mediaIds: ReadonlyArray<number>,
  ): Promise<number>;
  getMediaById(mediaId: number): Promise<GiftMediaRow | null>;
  recordGiftMessage(
    chatId: number,
    messageId: number,
    giftId: number,
    role: GiftMessageRole,
  ): Promise<void>;
  findGiftIdByMessage(chatId: number, messageId: number): Promise<number | null>;
  findBotCardMessage(giftId: number, chatId: number): Promise<GiftMessageRow | null>;
}

/**
 * Private DM-only secret claim & shopping repository.
 * INVARIANT: Every method takes `requesterUserId` and MUST enforce the SQL
 * NULL-safe partner visibility predicate:
 *   (g.visibility = 'group'  AND (g.owner_type = 'shared' OR g.owner_user_id != :requester))
 *   OR
 *   (g.visibility = 'secret' AND g.added_by_user_id = :requester)
 * Marking a gift as given MUST NEVER copy `gift_claims.secret_note` into `gifts.reaction_note`.
 */
export interface ClaimsRepository {
  listShoppableGifts(
    requesterUserId: number,
    query?: ListShoppableGiftsQuery,
  ): Promise<PaginatedResult<DmGiftView>>;
  getDmGiftById(requesterUserId: number, giftId: number): Promise<DmGiftView | null>;
  listClaimedByUser(requesterUserId: number): Promise<DmGiftView[]>;
  claimGift(requesterUserId: number, giftId: number): Promise<ClaimMutationResult>;
  markPurchased(requesterUserId: number, giftId: number): Promise<ClaimMutationResult>;
  releaseClaim(requesterUserId: number, giftId: number): Promise<boolean>;
  setSecretNote(
    requesterUserId: number,
    giftId: number,
    note: string | null,
  ): Promise<GiftClaimRow | null>;
  markGiven(
    requesterUserId: number,
    giftId: number,
    reactionNote?: string | null,
  ): Promise<DmGiftView | null>;
}

export interface Repositories {
  settings: SettingsRepository;
  sessions: SessionsRepository;
  gifts: GiftsRepository;
  claims: ClaimsRepository;
  ephemeral: EphemeralRepository;
}

// ---------------------------------------------------------------------------
// grammY Context & Handler Registrar Contracts
// ---------------------------------------------------------------------------

export interface BotContextFlavor {
  appConfig: AppConfig;
  repos: Repositories;
  activeGroupId: number;
}

export type BotContext = Context & BotContextFlavor;

export type HandlerRegistrar = (bot: Bot<BotContext>) => void;

export type registerOnboardingHandlers = HandlerRegistrar;
export type registerCaptureHandlers = HandlerRegistrar;

export interface BotHandlerRegistrars {
  registerOnboardingHandlers: registerOnboardingHandlers;
  registerCaptureHandlers: registerCaptureHandlers;
}
