import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import {
  fetchClaimedGifts,
  fetchGiftById,
  fetchGifts,
  fetchMe,
} from './api.ts';
import { AddGiftModal } from './components/AddGiftModal.tsx';
import { ClaimedTab } from './components/ClaimedTab.tsx';
import { FilterBar } from './components/FilterBar.tsx';
import { GiftCard } from './components/GiftCard.tsx';
import { GiftDetailSheet } from './components/GiftDetailSheet.tsx';
import { SettingsDrawer } from './components/SettingsDrawer.tsx';
import { t } from './i18n.ts';
import { getStartParam, initTelegramWebApp, syncBackButton } from './telegram.ts';
import type {
  AppLanguage,
  AppSettings,
  GiftItem,
  MeResponse,
  OwnerFilter,
  Priority,
  SortMode,
} from './types.ts';
import { parseDeepLinkedGiftId } from './utils/format.ts';

type ActiveTab = 'gallery' | 'claimed';

export function App() {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootLoading, setBootLoading] = useState(true);

  const [activeTab, setActiveTab] = useState<ActiveTab>('gallery');
  const [gifts, setGifts] = useState<GiftItem[]>([]);
  const [giftsLoading, setGiftsLoading] = useState(false);
  const [giftsError, setGiftsError] = useState<string | null>(null);

  const [claimedItems, setClaimedItems] = useState<GiftItem[]>([]);
  const [claimedLoading, setClaimedLoading] = useState(false);

  // Filters
  const [owner, setOwner] = useState<OwnerFilter>('all');
  const [priority, setPriority] = useState<Priority | null>(null);
  const [sort, setSort] = useState<SortMode>('priority');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  // Modals / Sheets / Drawers
  const [selectedGift, setSelectedGift] = useState<GiftItem | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const lang: AppLanguage = me?.settings.language ?? 'en';

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== undefined) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, 2600);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
    }, 220);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    initTelegramWebApp();
    let cancelled = false;

    const bootstrap = async () => {
      setBootLoading(true);
      setBootError(null);
      try {
        const meData = await fetchMe();
        if (cancelled) return;
        setMe(meData);

        const params = new URLSearchParams(window.location.search);
        const tabParam = params.get('tab');
        if (tabParam === 'claimed') {
          setActiveTab('claimed');
        }

        const deepGiftId = parseDeepLinkedGiftId(window.location.search, getStartParam());
        if (deepGiftId !== null) {
          try {
            const deepGift = await fetchGiftById(deepGiftId);
            if (!cancelled) {
              setSelectedGift(deepGift);
            }
          } catch {
            // If deep-linked gift was deleted, open gallery normally.
          }
        }
      } catch (err) {
        if (!cancelled) {
          setBootError(
            err instanceof Error
              ? err.message
              : t('en', 'app.authFallbackError'),
          );
        }
      } finally {
        if (!cancelled) {
          setBootLoading(false);
        }
      }
    };

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadGallery = useCallback(async () => {
    if (me === null) return;
    setGiftsLoading(true);
    setGiftsError(null);
    try {
      const res = await fetchGifts({
        owner,
        priority,
        q: debouncedSearch,
        sort,
      });
      setGifts(res.items);
    } catch (err) {
      setGiftsError(err instanceof Error ? err.message : t(lang, 'gallery.loadError'));
    } finally {
      setGiftsLoading(false);
    }
  }, [me, lang, owner, priority, debouncedSearch, sort]);

  const loadClaimed = useCallback(async () => {
    if (me === null) return;
    setClaimedLoading(true);
    try {
      const res = await fetchClaimedGifts();
      setClaimedItems(res.items);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t(lang, 'gallery.claimedLoadError'));
    } finally {
      setClaimedLoading(false);
    }
  }, [me, lang, showToast]);

  useEffect(() => {
    void loadGallery();
  }, [loadGallery]);

  useEffect(() => {
    void loadClaimed();
  }, [loadClaimed]);

  // Sync Telegram BackButton with open modals/drawers
  useEffect(() => {
    const anyModalOpen = selectedGift !== null || addOpen || settingsOpen;
    return syncBackButton(anyModalOpen, () => {
      if (settingsOpen) {
        setSettingsOpen(false);
      } else if (addOpen) {
        setAddOpen(false);
      } else if (selectedGift !== null) {
        setSelectedGift(null);
      }
    });
  }, [selectedGift, addOpen, settingsOpen]);

  const handleGiftUpdated = (updated: GiftItem) => {
    setSelectedGift((prev) => (prev?.id === updated.id ? updated : prev));
    void loadGallery();
    void loadClaimed();
  };

  const handleGiftRemoved = (giftId: number) => {
    setGifts((prev) => prev.filter((g) => g.id !== giftId));
    setClaimedItems((prev) => prev.filter((g) => g.id !== giftId));
  };

  const handleGiftCreated = (created: GiftItem) => {
    showToast(t(lang, 'toast.giftSaved', { title: created.title }));
    void loadGallery();
  };

  const handleSettingsSaved = (nextSettings: AppSettings) => {
    setMe((prev) => (prev ? { ...prev, settings: nextSettings } : prev));
  };

  if (bootLoading) {
    return (
      <main className="app-shell app-shell--center">
        <div className="empty-state">
          <div className="spinner" aria-hidden="true" />
          <p>{t(lang, 'app.loading')}</p>
        </div>
      </main>
    );
  }

  if (bootError !== null || me === null) {
    return (
      <main className="app-shell app-shell--center">
        <div className="empty-state">
          <div className="empty-state__icon" aria-hidden="true">
            🔒
          </div>
          <h1>{t(lang, 'app.openInTelegram')}</h1>
          <p>{bootError ?? t(lang, 'app.openInTelegramDesc')}</p>
        </div>
      </main>
    );
  }

  return (
    <div className="app-shell has-bottom-nav">
      <header className="app-header">
        <div className="app-header__title-wrap">
          <h1 className="app-header__title">🎁 {t(lang, 'app.title')}</h1>
        </div>
        <div className="app-header__actions">
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => setAddOpen(true)}
          >
            {t(lang, 'app.addGift')}
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={t(lang, 'app.settings')}
            onClick={() => setSettingsOpen(true)}
          >
            ⚙️
          </button>
        </div>
      </header>

      <main className="app-main">
        {activeTab === 'gallery' ? (
          <>
            <FilterBar
              lang={lang}
              owner={owner}
              priority={priority}
              sort={sort}
              search={search}
              partner={me.partner}
              partnerLabels={me.settings.partner_labels}
              onOwnerChange={setOwner}
              onPriorityChange={setPriority}
              onSortChange={setSort}
              onSearchChange={setSearch}
            />

            {giftsError !== null && (
              <div className="banner banner--error" role="alert">
                {giftsError}
              </div>
            )}

            {giftsLoading && gifts.length === 0 ? (
              <div className="empty-state">{t(lang, 'gallery.loading')}</div>
            ) : gifts.length === 0 ? (
              <div className="empty-state">
                <div className="empty-state__icon" aria-hidden="true">
                  ✨
                </div>
                <h2>{t(lang, 'gallery.emptyTitle')}</h2>
                <p>
                  {t(lang, 'gallery.emptyHint', { action: t(lang, 'app.addGift') })}
                </p>
              </div>
            ) : (
              <div className="gift-grid">
                {gifts.map((gift) => (
                  <GiftCard
                    key={gift.id}
                    lang={lang}
                    gift={gift}
                    currentUserId={me.user.user_id}
                    users={me.users}
                    partnerLabels={me.settings.partner_labels}
                    defaultCurrency={me.settings.default_currency}
                    onOpen={setSelectedGift}
                  />
                ))}
              </div>
            )}
          </>
        ) : (
          <ClaimedTab
            lang={lang}
            items={claimedItems}
            loading={claimedLoading}
            currentUserId={me.user.user_id}
            users={me.users}
            partnerLabels={me.settings.partner_labels}
            defaultCurrency={me.settings.default_currency}
            onOpenGift={setSelectedGift}
          />
        )}
      </main>

      <nav className="bottom-nav" aria-label={t(lang, 'app.primaryTabs')}>
        <button
          type="button"
          className={`bottom-nav__btn${activeTab === 'gallery' ? ' is-active' : ''}`}
          onClick={() => setActiveTab('gallery')}
        >
          <span aria-hidden="true">🎁</span>
          <span>{t(lang, 'app.tabGallery')}</span>
        </button>
        <button
          type="button"
          className={`bottom-nav__btn${activeTab === 'claimed' ? ' is-active' : ''}`}
          onClick={() => setActiveTab('claimed')}
        >
          <span aria-hidden="true">🛍️</span>
          <span>{t(lang, 'app.tabMyClaims', { count: claimedItems.length })}</span>
        </button>
      </nav>

      <AddGiftModal
        lang={lang}
        open={addOpen}
        onClose={() => setAddOpen(false)}
        defaultCurrency={me.settings.default_currency}
        partner={me.partner}
        partnerLabels={me.settings.partner_labels}
        onCreated={handleGiftCreated}
      />

      <GiftDetailSheet
        lang={lang}
        gift={selectedGift}
        onClose={() => setSelectedGift(null)}
        currentUserId={me.user.user_id}
        partner={me.partner}
        users={me.users}
        partnerLabels={me.settings.partner_labels}
        defaultCurrency={me.settings.default_currency}
        onUpdated={handleGiftUpdated}
        onDeleted={handleGiftRemoved}
        onGiven={handleGiftRemoved}
        onToast={showToast}
      />

      <SettingsDrawer
        lang={lang}
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={me.settings}
        users={me.users}
        onSaved={handleSettingsSaved}
        onToast={showToast}
      />

      {toast !== null && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}
