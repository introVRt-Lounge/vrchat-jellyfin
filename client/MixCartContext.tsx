/**
 * Listen mix cart: the hand-picked running order shared by the album page and
 * the library search pane. Held above the routes so adding from an album and
 * then searching for more keeps one cart; mirrored to localStorage so a reload
 * mid-build does not drop the set.
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { fetchJsonWithRetry } from '../src/httpRetry';
import { CART_MAX_RUNTIME_MS, TICKS_PER_MS } from '../src/audio/listenCue';

export type MixCartTrack = {
  itemId: string;
  name: string | null;
  artist: string | null;
  albumId?: string | null;
  runtimeTicks?: number | null;
};

/** Matches CART_MAX in src/audio/listenCart.ts. */
export const MIX_CART_MAX = 100;

const STORAGE_KEY = 'listen.mixCart.v1';

export type MixCart = {
  tracks: MixCartTrack[];
  count: number;
  totalTicks: number;
  totalMs: number;
  isFull: boolean;
  /** Runtime, not track count, is what makes a bake long and a file big. */
  isOverRuntime: boolean;
  has: (itemId: string) => boolean;
  add: (track: MixCartTrack) => void;
  addMany: (tracks: MixCartTrack[]) => void;
  remove: (itemId: string) => void;
  move: (from: number, to: number) => void;
  clear: () => void;
  /** Single-level undo, so a half-present user can be brave with reorder and remove. */
  undo: () => void;
  canUndo: boolean;
  lastAction: string | null;
};

const MixCartContext = createContext<MixCart | null>(null);

function readStored(): MixCartTrack[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((row) => row && typeof row.itemId === 'string' && row.itemId)
      .slice(0, MIX_CART_MAX)
      .map((row) => ({
        itemId: row.itemId as string,
        name: typeof row.name === 'string' ? row.name : null,
        artist: typeof row.artist === 'string' ? row.artist : null,
        albumId: typeof row.albumId === 'string' ? row.albumId : null,
        runtimeTicks: typeof row.runtimeTicks === 'number' ? row.runtimeTicks : null,
      }));
  } catch {
    return [];
  }
}

/** Append without duplicates; the cart is an order, so a track appears once. */
export function appendCartTracks(
  current: MixCartTrack[],
  incoming: MixCartTrack[],
): MixCartTrack[] {
  const next = current.slice();
  const seen = new Set(next.map((track) => track.itemId));
  for (const track of incoming) {
    if (!track?.itemId || seen.has(track.itemId) || next.length >= MIX_CART_MAX) continue;
    seen.add(track.itemId);
    next.push(track);
  }
  return next;
}

export function moveCartTrack(tracks: MixCartTrack[], from: number, to: number): MixCartTrack[] {
  if (from === to) return tracks;
  if (from < 0 || from >= tracks.length) return tracks;
  const target = Math.max(0, Math.min(tracks.length - 1, to));
  const next = tracks.slice();
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved);
  return next;
}

/** `?cart=id,id,id` on any Listen page rehydrates a shared or agent-built cart. */
export function cartIdsFromSearch(search: string): string[] {
  const raw = new URLSearchParams(search).get('cart') || '';
  return raw
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .slice(0, MIX_CART_MAX);
}

export function MixCartProvider({ children }: { children: React.ReactNode }) {
  const [tracks, setTracks] = useState<MixCartTrack[]>(() => readStored());
  const [undoState, setUndoState] = useState<{ tracks: MixCartTrack[]; action: string } | null>(
    null,
  );

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(tracks));
    } catch {
      // A blocked storage quota must not break cart building.
    }
  }, [tracks]);

  /** Every mutation snapshots the order it replaced, so undo is always one tap away. */
  const mutate = useCallback(
    (action: string, next: (current: MixCartTrack[]) => MixCartTrack[]) => {
      setTracks((current) => {
        const updated = next(current);
        if (updated !== current) setUndoState({ tracks: current, action });
        return updated;
      });
    },
    [],
  );

  const addMany = useCallback(
    (incoming: MixCartTrack[]) => {
      mutate(incoming.length === 1 ? 'Added a track' : `Added ${incoming.length} tracks`, (current) =>
        appendCartTracks(current, incoming),
      );
    },
    [mutate],
  );

  useEffect(() => {
    const ids = cartIdsFromSearch(window.location.search);
    if (!ids.length) return;
    let cancelled = false;
    // Retries 503 while Jellyfin auth warms up, same as the catalog GETs.
    fetchJsonWithRetry<{ tracks?: MixCartTrack[] }>(
      `/listen/cart/tracks?ids=${encodeURIComponent(ids.join(','))}`,
    )
      .then((data) => {
        if (cancelled || !Array.isArray(data.tracks)) return;
        addMany(data.tracks);
        const url = new URL(window.location.href);
        url.searchParams.delete('cart');
        window.history.replaceState(null, '', url.toString());
      })
      .catch(() => {
        // A dead share link just leaves the current cart alone.
      });
    return () => {
      cancelled = true;
    };
  }, [addMany]);

  const value = useMemo<MixCart>(() => {
    const totalTicks = tracks.reduce(
      (sum, track) => sum + (typeof track.runtimeTicks === 'number' ? track.runtimeTicks : 0),
      0,
    );
    const totalMs = Math.round(totalTicks / TICKS_PER_MS);
    return {
      tracks,
      count: tracks.length,
      totalTicks,
      totalMs,
      isFull: tracks.length >= MIX_CART_MAX,
      isOverRuntime: totalMs > CART_MAX_RUNTIME_MS,
      has: (itemId: string) => tracks.some((track) => track.itemId === itemId),
      add: (track: MixCartTrack) => addMany([track]),
      addMany,
      remove: (itemId: string) =>
        mutate('Removed a track', (current) =>
          current.filter((track) => track.itemId !== itemId),
        ),
      move: (from: number, to: number) =>
        mutate('Moved a track', (current) => moveCartTrack(current, from, to)),
      clear: () => mutate('Cleared the cart', () => []),
      undo: () => {
        if (!undoState) return;
        setTracks(undoState.tracks);
        setUndoState(null);
      },
      canUndo: undoState != null,
      lastAction: undoState?.action ?? null,
    };
  }, [tracks, addMany, mutate, undoState]);

  return <MixCartContext.Provider value={value}>{children}</MixCartContext.Provider>;
}

export function useMixCart(): MixCart {
  const cart = useContext(MixCartContext);
  if (!cart) throw new Error('useMixCart requires MixCartProvider');
  return cart;
}
