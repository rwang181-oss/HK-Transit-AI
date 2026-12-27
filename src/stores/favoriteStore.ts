import type { ServiceNote } from '@/src/journey/search/routeCatalog';
import { create } from 'zustand';
import { storage } from '@/src/database';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { ArrivalQuery } from '@/src/journey/realtime/stopArrivals';
import type { ProviderId } from '@/src/journey/providers/types';
import { createKmbServiceVariant } from '@/src/journey/providers/kmbServiceVariant';

export interface RouteIdentity {
  provider: ProviderId;
  route: string;
  bound: 'O' | 'I';
  routeVariant?: string;
  serviceType?: number;
  stopId: string;
  stopSeq?: number;
  joint?: boolean;
  partner?: ArrivalQuery;
  serviceNote?: ServiceNote;
  terminus?: boolean;
}

export interface FavoriteRoute extends RouteIdentity {
  dest_en: string;
  dest_tc: string;
  stopNameEn: string;
  stopNameTc: string;
  serviceType: number;
}

export interface FavoriteStop {
  provider?: ProviderId;
  route?: string;
  bound?: 'O' | 'I';
  routeVariant?: string;
  stopSeq?: number;
  joint?: boolean;
  partner?: ArrivalQuery;
  serviceNote?: ServiceNote;
  terminus?: boolean;
  stopId: string;
  name_en: string;
  name_tc: string;
}

export interface FavoritePersistedStateV1 {
  favoriteRoutes: Array<Omit<FavoriteRoute, 'provider'>>;
  favoriteStops: FavoriteStop[];
}

interface FavoriteState {
  favoriteRoutes: FavoriteRoute[];
  favoriteStops: FavoriteStop[];
  addRoute: (r: FavoriteRoute) => void;
  removeRoute: (identity: RouteIdentity) => void;
  isRouteFavorited: (identity: RouteIdentity) => boolean;
  addStop: (s: FavoriteStop) => void;
  removeStop: (stopId: string, provider?: ProviderId) => void;
  isStopFavorited: (stopId: string, provider?: ProviderId) => boolean;
}

function resolvedRouteVariant(identity: RouteIdentity): string | undefined {
  return identity.routeVariant ?? (
    identity.provider === 'KMB'
      ? createKmbServiceVariant(Number(identity.serviceType) || 1)
      : undefined
  );
}

// Old favorites have no sequence. They still identify the saved physical stop.
function sameVisit(a: RouteIdentity, b: RouteIdentity) {
  return !a.stopSeq || !b.stopSeq || a.stopSeq === b.stopSeq;
}

export function migrateFavoriteState(
  persistedState: FavoritePersistedStateV1 | unknown,
  version: number
): unknown {
  if (version >= 3 || !persistedState || typeof persistedState !== 'object') return persistedState;
  const state = persistedState as { favoriteRoutes?: unknown[] };
  return {
    ...state,
    favoriteRoutes: Array.isArray(state.favoriteRoutes)
      ? state.favoriteRoutes.map((favorite) => {
        if (!favorite || typeof favorite !== 'object') return favorite;
        const route = favorite as Partial<FavoriteRoute>;
        const provider = route.provider ?? 'KMB';
        return {
          ...route,
          provider,
          routeVariant: route.routeVariant ?? (
            provider === 'KMB'
              ? createKmbServiceVariant(Number(route.serviceType) || 1)
              : undefined
          ),
        };
      })
      : [],
  };
}

export const useFavoriteStore = create<FavoriteState>()(
  persist(
    (set, get) => ({
      favoriteRoutes: [],
      favoriteStops: [],

      addRoute: (r) => {
        if (get().isRouteFavorited(r)) return;
        const normalized = { ...r, routeVariant: resolvedRouteVariant(r) };
        set((state) => ({
          favoriteRoutes: [...state.favoriteRoutes, normalized],
        }));
      },

      removeRoute: (identity) => {
        set((state) => ({
          favoriteRoutes: state.favoriteRoutes.filter(
            (fr) =>
              !(
                fr.provider === identity.provider &&
                fr.route === identity.route &&
                fr.bound === identity.bound &&
                fr.routeVariant === resolvedRouteVariant(identity) &&
                fr.stopId === identity.stopId && sameVisit(fr, identity)
              )
          ),
        }));
      },

      isRouteFavorited: (identity) => {
        return get().favoriteRoutes.some(
          (fr) =>
            fr.provider === identity.provider &&
            fr.route === identity.route &&
            fr.bound === identity.bound &&
            fr.routeVariant === resolvedRouteVariant(identity) &&
            fr.stopId === identity.stopId && sameVisit(fr, identity)
        );
      },

      addStop: (s) => {
        if (get().isStopFavorited(s.stopId, s.provider)) return;
        set((state) => ({
          favoriteStops: [...state.favoriteStops, s],
        }));
      },

      removeStop: (stopId, provider = 'KMB') => {
        set((state) => ({
          favoriteStops: state.favoriteStops.filter(
            (fs) => fs.stopId !== stopId || (fs.provider ?? 'KMB') !== provider
          ),
        }));
      },

      isStopFavorited: (stopId, provider = 'KMB') => {
        return get().favoriteStops.some((fs) => fs.stopId === stopId && (fs.provider ?? 'KMB') === provider);
      },
    }),
    {
      name: 'hk-transit-favorites',
      version: 3,
      migrate: migrateFavoriteState,
      storage: createJSONStorage(() => ({
        getItem: async (name) => storage.getItem(name),
        setItem: async (name, value) => storage.setItem(name, value),
        removeItem: async (name) => storage.removeItem(name),
      })),
    }
  )
);
