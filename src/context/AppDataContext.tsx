import React, { createContext, useContext, useState, useEffect, useMemo, useRef } from 'react';
import { collection, onSnapshot, query, orderBy, limit } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { GameMode, Tournament, Banner, AppNotification } from '../types';
import { filterActiveHomeModes } from '../utils/modeUtils';

interface AppDataContextValue {
  gameModes: GameMode[];
  activeGameModes: GameMode[];
  modesLoaded: boolean;
  matches: Tournament[];
  matchesLoaded: boolean;
  banners: Banner[];
  heroBanners: Banner[];
  bannersLoaded: boolean;
  notifications: AppNotification[];
  notificationsLoaded: boolean;
  getUnreadNotificationCount: (userId?: string) => number;
}

const AppDataContext = createContext<AppDataContextValue | null>(null);

interface AppDataProviderProps {
  enabled: boolean;
  children: React.ReactNode;
}

/**
 * Single centralized real-time Firestore subscription provider for core public/shared collections.
 *
 * Prevents:
 * - Duplicate Firestore `onSnapshot` listeners across Home, HomeHeader, EsportsGamesGrid,
 *   GameModes, Tournaments, GlobalNotificationListener, and Admin views.
 * - Full-screen blank flashes and skeleton resets when navigating between tabs or when
 *   background snapshots arrive.
 * - Untracked fallback listener leaks.
 */
export function AppDataProvider({ enabled, children }: AppDataProviderProps) {
  const [gameModes, setGameModes] = useState<GameMode[]>([]);
  const [modesLoaded, setModesLoaded] = useState(false);

  const [matches, setMatches] = useState<Tournament[]>([]);
  const [matchesLoaded, setMatchesLoaded] = useState(false);

  const [banners, setBanners] = useState<Banner[]>([]);
  const [bannersLoaded, setBannersLoaded] = useState(false);

  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [notificationsLoaded, setNotificationsLoaded] = useState(false);

  // Track whether listeners are active to avoid redundant teardowns
  const listenersAttachedRef = useRef(false);

  useEffect(() => {
    if (!enabled) {
      listenersAttachedRef.current = false;
      return;
    }
    if (listenersAttachedRef.current) return;
    listenersAttachedRef.current = true;

    // 1. Canonical dynamic Game Modes (Single Source of Truth for Home Screen + Host Management)
    const qModes = query(collection(db, 'gameModes'), orderBy('order', 'asc'), limit(100));
    const unsubModes = onSnapshot(
      qModes,
      (snapshot) => {
        const fetched: GameMode[] = snapshot.docs.map((docSnap) => {
          const data = docSnap.data() as any;
          return {
            ...data,
            id: data.id || docSnap.id,
            docId: docSnap.id,
            gameId: data.gameId || 'freefire',
            isActive: data.isActive !== false,
            order: typeof data.order === 'number' ? data.order : Number(data.order) || 0,
          };
        });
        setGameModes(fetched);
        setModesLoaded(true);
      },
      (err) => {
        // Keep already-loaded modes visible during transient network issues
        handleFirestoreError(err, OperationType.LIST, 'gameModes');
        setModesLoaded(true);
      }
    );

    // 2. Shared Matches listener (bounded & sorted; never clears loaded matches on transient errors)
    const qMatches = query(collection(db, 'matches'), orderBy('createdAt', 'desc'), limit(120));
    let unsubMatchesFallback: (() => void) | null = null;
    const unsubMatches = onSnapshot(
      qMatches,
      (snapshot) => {
        const fetched = snapshot.docs.map((docSnap) => ({
          id: docSnap.id,
          ...docSnap.data(),
        })) as Tournament[];
        setMatches(fetched);
        setMatchesLoaded(true);
      },
      (err) => {
        if (err.message?.includes('index') && !unsubMatchesFallback) {
          // Properly tracked fallback if index is missing
          unsubMatchesFallback = onSnapshot(
            query(collection(db, 'matches'), limit(120)),
            (snap) => {
              setMatches(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Tournament));
              setMatchesLoaded(true);
            },
            (fallbackErr) => {
              handleFirestoreError(fallbackErr, OperationType.LIST, 'matches');
              setMatchesLoaded(true);
            }
          );
        } else {
          handleFirestoreError(err, OperationType.LIST, 'matches');
          setMatchesLoaded(true);
        }
      }
    );

    // 3. Shared Banners listener (uses simple orderBy('order') without composite inequality index issues)
    const qBanners = query(collection(db, 'banners'), orderBy('order', 'asc'), limit(30));
    const unsubBanners = onSnapshot(
      qBanners,
      (snapshot) => {
        const fetched = snapshot.docs
          .map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }) as Banner)
          .filter((b) => b.isActive !== false);
        setBanners(fetched);
        setBannersLoaded(true);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'banners');
        setBannersLoaded(true);
      }
    );

    // 4. Shared Notifications listener (reused by both HomeHeader badge and GlobalNotificationListener)
    const qNotifs = query(collection(db, 'notifications'), orderBy('createdAt', 'desc'), limit(20));
    const unsubNotifs = onSnapshot(
      qNotifs,
      (snapshot) => {
        const fetched = snapshot.docs.map((docSnap) => ({
          id: docSnap.id,
          ...docSnap.data(),
        })) as AppNotification[];
        setNotifications(fetched);
        setNotificationsLoaded(true);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'notifications');
        setNotificationsLoaded(true);
      }
    );

    return () => {
      listenersAttachedRef.current = false;
      unsubModes();
      unsubMatches();
      if (unsubMatchesFallback) unsubMatchesFallback();
      unsubBanners();
      unsubNotifs();
    };
  }, [enabled]);

  const activeGameModes = useMemo(() => filterActiveHomeModes(gameModes), [gameModes]);

  const heroBanners = useMemo(
    () => banners.filter((b) => b.type === 'main' || b.type === 'offer'),
    [banners]
  );

  const value = useMemo<AppDataContextValue>(() => ({
    gameModes,
    activeGameModes,
    modesLoaded,
    matches,
    matchesLoaded,
    banners,
    heroBanners,
    bannersLoaded,
    notifications,
    notificationsLoaded,
    getUnreadNotificationCount: (userId?: string) => {
      if (!userId) return notifications.length;
      let unread = 0;
      for (const n of notifications) {
        if (!n.readBy || !n.readBy.includes(userId)) unread++;
      }
      return unread;
    },
  }), [
    gameModes,
    activeGameModes,
    modesLoaded,
    matches,
    matchesLoaded,
    banners,
    heroBanners,
    bannersLoaded,
    notifications,
    notificationsLoaded,
  ]);

  return <AppDataContext.Provider value={value}>{children}</AppDataContext.Provider>;
}

export function useAppData(): AppDataContextValue {
  const ctx = useContext(AppDataContext);
  if (!ctx) {
    throw new Error('useAppData must be used within an AppDataProvider');
  }
  return ctx;
}
