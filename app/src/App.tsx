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
import { initTelegramWebApp, syncBackButton } from './telegram.ts';
import type {
  AppSettings,
  BudgetFilter,
  GiftItem,
  MeResponse,
  OwnerFilter,
  Priority,
  SortMode,
} from './types.ts';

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
  const [budget, setBudget] = useState<BudgetFilter>('all');
  const [sort, setSort] = useState<SortMode>('priority');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  // Modals / Sheets / Drawers
  const [selectedGift, setSelectedGift] = useState<GiftItem | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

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
        if (tabParam === 'claimed' && meData.mode === 'dm') {
          setActiveTab('claimed');
        }

        const giftParam = params.get('gift');
        if (giftParam !== null && /^[1-9]\d*$/.test(giftParam)) {
          try {
            const deepGift = await fetchGiftById(Number(giftParam));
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
              : 'Unable to authenticate with Telegram Mini App.',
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
        budget,
        q: debouncedSearch,
        sort,
      });
      setGifts(res.items);
    } catch (err) {
      setGiftsError(err instanceof Error ? err.message : 'Failed to load gifts');
    } finally {
      setGiftsLoading(false);
    }
  }, [me, owner, priority, budget, debouncedSearch, sort]);

  const loadClaimed = useCallback(async () => {
    if (me === null || me.mode !== 'dm') return;
    setClaimedLoading(true);
    try {
      const res = await fetchClaimedGifts();
      setClaimedItems(res.items);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load claimed gifts');
    } finally {
      setClaimedLoading(false);
    }
  }, [me, showToast]);

  useEffect(() => {
    void loadGallery();
  }, [loadGallery]);

  useEffect(() => {
    if (me?.mode === 'dm') {
      void loadClaimed();
    }
  }, [me?.mode, loadClaimed]);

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
    if (me?.mode === 'dm') {
      void loadClaimed();
    }
  };

  const handleGiftRemoved = (giftId: number) => {
    setGifts((prev) => prev.filter((g) => g.id !== giftId));
    setClaimedItems((prev) => prev.filter((g) => g.id !== giftId));
  };

  const handleGiftCreated = (created: GiftItem) => {
    showToast(`Saved "${created.title}"`);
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
          <p>Loading Gift Gallery...</p>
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
          <h1>Open in Telegram</h1>
          <p>{bootError ?? 'This Mini App must be opened from your Telegram Gift Bot.'}</p>
        </div>
      </main>
    );
  }

  const isDm = me.mode === 'dm';

  return (
    <div className={`app-shell${isDm ? ' has-bottom-nav' : ''}`}>
      <header className="app-header">
        <div className="app-header__title-wrap">
          <h1 className="app-header__title">🎁 Gift Gallery</h1>
          <span className={`mode-pill mode-pill--${me.mode}`}>
            {isDm ? '🔒 Secret DM' : '💑 Group'}
          </span>
        </div>
        <div className="app-header__actions">
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => setAddOpen(true)}
          >
            + Add Gift
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Settings"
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
              owner={owner}
              priority={priority}
              budget={budget}
              sort={sort}
              search={search}
              partner={me.partner}
              partnerLabels={me.settings.partner_labels}
              defaultCurrency={me.settings.default_currency}
              onOwnerChange={setOwner}
              onPriorityChange={setPriority}
              onBudgetChange={setBudget}
              onSortChange={setSort}
              onSearchChange={setSearch}
            />

            {giftsError !== null && (
              <div className="banner banner--error" role="alert">
                {giftsError}
              </div>
            )}

            {giftsLoading && gifts.length === 0 ? (
              <div className="empty-state">Loading gifts...</div>
            ) : gifts.length === 0 ? (
              <div className="empty-state">
                <div className="empty-state__icon" aria-hidden="true">
                  ✨
                </div>
                <h2>No gifts here yet</h2>
                <p>
                  Tap <strong>+ Add Gift</strong> or drop a link or photo in your couple group chat.
                </p>
              </div>
            ) : (
              <div className="gift-grid">
                {gifts.map((gift) => (
                  <GiftCard
                    key={gift.id}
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

      {isDm && (
        <nav className="bottom-nav" aria-label="Primary tabs">
          <button
            type="button"
            className={`bottom-nav__btn${activeTab === 'gallery' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('gallery')}
          >
            <span aria-hidden="true">🎁</span>
            <span>Gallery</span>
          </button>
          <button
            type="button"
            className={`bottom-nav__btn${activeTab === 'claimed' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('claimed')}
          >
            <span aria-hidden="true">🛍️</span>
            <span>My Claims ({claimedItems.length})</span>
          </button>
        </nav>
      )}

      <AddGiftModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        defaultCurrency={me.settings.default_currency}
        partner={me.partner}
        partnerLabels={me.settings.partner_labels}
        onCreated={handleGiftCreated}
      />

      <GiftDetailSheet
        gift={selectedGift}
        onClose={() => setSelectedGift(null)}
        mode={me.mode}
        botUsername={me.botUsername}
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
