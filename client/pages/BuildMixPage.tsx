/**
 * Build a mix: track-first, keyboard-first.
 *
 * The album path answers "what record is this?". This answers "what goes in the
 * set?", which is a different question and was badly served by searching albums
 * and drilling in. Rows are tracks, the genre facet filters them, and the
 * whole thing is driveable without the mouse - type, arrow, Enter.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Autocomplete,
  AutocompleteItem,
  Button,
  Chip,
  Input,
  Progress,
  Select,
  SelectItem,
} from '@heroui/react';
import { MagnifyingGlassIcon, PlayIcon, StopIcon } from '@heroicons/react/24/outline';
import { formatRuntime } from '../formatRuntime';
import { formatSpanMs } from '../../src/audio/listenCue';
import { useMixCart } from '../MixCartContext';
import MixCartPanel from '../components/MixCartPanel';

type IndexedRow = {
  itemId: string;
  name: string | null;
  artist: string | null;
  album: string | null;
  albumId: string | null;
  genres: string[];
  year: number | null;
  runtimeTicks: number | null;
  playCount: number;
  favorite: boolean;
  copies: number;
};

type IndexInfo = {
  status: string;
  trackCount: number;
  builtAt: string | null;
  building?: boolean;
  scanned?: number;
};

/**
 * Put the genre being filtered on first.
 *
 * Genres come back alphabetically, and a track tagged
 * [Christmas Music, House, Pop, Pop Rock] showed its first two - so a House
 * filter looked like it was returning things that are not House. They were.
 */
function orderedGenres(genres: string[], filtered: string): string[] {
  if (!filtered) return genres;
  return [filtered, ...genres.filter((g) => g !== filtered)];
}

const TARGETS = [
  { key: '0', label: 'No target' },
  { key: '1800000', label: '30 minutes' },
  { key: '3600000', label: '1 hour' },
  { key: '7200000', label: '2 hours' },
  { key: '14400000', label: '4 hours' },
];

function BuildMixPage() {
  const { libraryId } = useParams();
  const navigate = useNavigate();
  const cart = useMixCart();

  // Search and facet live in the URL, so Back returns to the same shortlist.
  const [searchParams, setSearchParams] = useSearchParams();
  const q = searchParams.get('q') ?? '';
  const genre = searchParams.get('genre') ?? '';
  const sort = searchParams.get('sort') ?? 'relevance';
  const targetMs = Number(searchParams.get('target') ?? '0') || 0;

  const patchParams = useCallback(
    (patch: Record<string, string>) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(patch)) {
            if (value) next.set(key, value);
            else next.delete(key);
          }
          next.delete('cart');
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const [rows, setRows] = useState<IndexedRow[]>([]);
  const [total, setTotal] = useState(0);
  const [index, setIndex] = useState<IndexInfo | null>(null);
  const [genres, setGenres] = useState<Array<{ genre: string; tracks: number }>>([]);
  const [busy, setBusy] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState('');
  const [previewError, setPreviewError] = useState('');
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!libraryId) return;
    let cancelled = false;
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (genre) params.set('genre', genre);
    if (sort !== 'relevance') params.set('sort', sort);
    setBusy(true);
    const timer = window.setTimeout(() => {
      fetch(`/music/${libraryId}/search?${params}`)
        .then((response) => (response.ok ? response.json() : { tracks: [] }))
        .then((data: { tracks?: IndexedRow[]; total?: number; index?: IndexInfo }) => {
          if (cancelled) return;
          setRows(Array.isArray(data.tracks) ? data.tracks : []);
          setTotal(typeof data.total === 'number' ? data.total : 0);
          if (data.index) setIndex(data.index);
          setCursor(0);
        })
        .catch(() => {
          if (!cancelled) setRows([]);
        })
        .finally(() => {
          if (!cancelled) setBusy(false);
        });
      // Short debounce only: the index answers locally, so this is about
      // coalescing keystrokes, not about protecting a slow backend.
    }, 90);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [libraryId, q, genre, sort]);

  useEffect(() => {
    if (!libraryId) return;
    fetch(`/music/${libraryId}/index/genres`)
      .then((response) => (response.ok ? response.json() : { genres: [] }))
      .then((data: { genres?: Array<{ genre: string; tracks: number }> }) =>
        setGenres(Array.isArray(data.genres) ? data.genres : []),
      )
      .catch(() => setGenres([]));
  }, [libraryId, index?.trackCount]);

  // While the first build runs, keep asking - it is a long job by design.
  useEffect(() => {
    if (!libraryId || !index?.building) return;
    const timer = window.setInterval(() => {
      fetch(`/music/${libraryId}/index`)
        .then((response) => (response.ok ? response.json() : null))
        .then((data: IndexInfo | null) => data && setIndex(data))
        .catch(() => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [libraryId, index?.building]);

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  const preview = useCallback((row: IndexedRow) => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setPreviewError('');
    if (playing === row.itemId) {
      setPlaying('');
      return;
    }
    const audio = new Audio(`/tracks/${row.itemId}/preview`);
    audio.addEventListener('ended', () => setPlaying(''));
    // A silent revert to the play icon is indistinguishable from a dead button,
    // which is exactly how the broken preview looked for a week. Say it failed.
    audio.addEventListener('error', () => {
      setPlaying('');
      setPreviewError(`Could not preview ${row.name || 'that track'}.`);
    });
    audioRef.current = audio;
    setPlaying(row.itemId);
    void audio.play().catch(() => {
      setPlaying('');
      setPreviewError(`Could not preview ${row.name || 'that track'}.`);
    });
  }, [playing]);

  useEffect(() => () => audioRef.current?.pause(), []);

  const addRow = useCallback(
    (row: IndexedRow) => {
      cart.add({
        itemId: row.itemId,
        name: row.name,
        artist: row.artist,
        albumId: row.albumId,
        runtimeTicks: row.runtimeTicks,
      });
    },
    [cart],
  );

  const onSearchKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCursor((c) => Math.min(rows.length - 1, c + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const row = rows[cursor];
      // Ctrl/Cmd+Enter auditions instead of adding; plain Enter is the hot path.
      if (row && (e.ctrlKey || e.metaKey)) preview(row);
      else if (row) addRow(row);
    } else if (e.key === 'Escape') {
      patchParams({ q: '' });
    }
  };

  const remainingMs = targetMs ? targetMs - cart.totalMs : 0;
  const fits = useMemo(
    () => (remainingMs > 0 ? rows.filter((r) => (r.runtimeTicks || 0) / 10_000 <= remainingMs).length : 0),
    [rows, remainingMs],
  );

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto">
      <Button variant="ghost" className="mb-4" onPress={() => navigate(`/listen/${libraryId}`)}>
        ← Albums
      </Button>
      <h1 className="text-2xl sm:text-3xl font-bold mb-1">Build a mix</h1>
      <p className="text-sm text-gray-400 mb-4">
        Type to find tracks, not albums. Arrow keys move, Enter adds, Ctrl+Enter auditions from
        30% in.
      </p>

      {index?.building && (
        <div className="mb-4 rounded border border-blue-900 bg-blue-950/40 p-3">
          <p className="text-sm text-blue-200">
            Indexing this library — {index.scanned ?? 0} tracks scanned. Search gets fast once this
            finishes, and it only happens again when you ask.
          </p>
          <Progress aria-label="Indexing" isIndeterminate className="mt-2" size="sm" />
        </div>
      )}

      <div className="flex flex-col gap-4 lg:flex-row">
        {/* Facet column: 828 genres needs typing, not a dropdown. */}
        <aside className="w-full shrink-0 lg:w-64">
          <Autocomplete
            label="Genre"
            placeholder="Any genre"
            aria-label="Filter by genre"
            defaultItems={genres}
            selectedKey={genre || null}
            onSelectionChange={(key) => patchParams({ genre: key ? String(key) : '' })}
            allowsCustomValue={false}
          >
            {(item: { genre: string; tracks: number }) => (
              <AutocompleteItem key={item.genre} textValue={item.genre}>
                {item.genre}
                <span className="ml-2 text-xs text-gray-500">{item.tracks}</span>
              </AutocompleteItem>
            )}
          </Autocomplete>

          <Select
            label="Order"
            className="mt-3"
            selectedKeys={new Set([sort])}
            onSelectionChange={(keys) => patchParams({ sort: String(Array.from(keys)[0] || '') })}
          >
            <SelectItem key="relevance">Best match</SelectItem>
            <SelectItem key="played">Most played</SelectItem>
            <SelectItem key="recent">Recently added</SelectItem>
          </Select>

          <Select
            label="Target length"
            className="mt-3"
            selectedKeys={new Set([String(targetMs)])}
            onSelectionChange={(keys) => patchParams({ target: String(Array.from(keys)[0] || '') })}
          >
            {TARGETS.map((t) => (
              <SelectItem key={t.key}>{t.label}</SelectItem>
            ))}
          </Select>

          {targetMs > 0 && (
            <p className="mt-2 text-sm text-gray-300" data-testid="slot-budget">
              {formatSpanMs(cart.totalMs)} of {formatSpanMs(targetMs)}
              {remainingMs > 0 ? (
                <>
                  {' · '}
                  {formatSpanMs(remainingMs)} left, {fits} of these fit
                </>
              ) : (
                <span className="text-amber-300"> · full</span>
              )}
            </p>
          )}

          {index && !index.building && (
            <p className="mt-4 text-xs text-gray-500">
              {index.trackCount} tracks indexed.{' '}
              <button
                type="button"
                className="underline"
                onClick={() => {
                  void fetch(`/music/${libraryId}/index`, { method: 'POST' })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((d: IndexInfo | null) => d && setIndex({ ...d, building: true }));
                }}
              >
                Rescan
              </button>
            </p>
          )}
        </aside>

        <div className="min-w-0 flex-1">
          <Input
            ref={searchRef}
            type="search"
            aria-label="Search tracks"
            placeholder="Track, artist or album…"
            value={q}
            onChange={(e) => patchParams({ q: e.target.value })}
            onKeyDown={onSearchKey}
            startContent={<MagnifyingGlassIcon className="w-4 h-4" />}
          />
          <p className="mt-2 text-sm text-gray-400">
            {busy
              ? 'Searching…'
              : total > rows.length
                ? `Showing ${rows.length} of ${total.toLocaleString()} matches`
                : `${rows.length} ${rows.length === 1 ? 'track' : 'tracks'}`}
            {genre ? ` in ${genre}` : ''}
            {!busy && total > rows.length && (
              <span className="text-gray-500"> · narrow it by typing</span>
            )}
          </p>
          {previewError && (
            <p className="mt-1 text-sm text-amber-300" role="alert" data-testid="preview-error">
              {previewError}
            </p>
          )}

          <ul className="mt-3 divide-y divide-gray-800">
            {rows.map((row, i) => (
              <li
                key={row.itemId}
                className={`flex items-center gap-3 py-2 text-sm ${
                  i === cursor ? 'bg-gray-800/70' : ''
                }`}
                onMouseEnter={() => setCursor(i)}
              >
                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  aria-label={`Audition ${row.name || 'track'}`}
                  onPress={() => preview(row)}
                >
                  {playing === row.itemId ? (
                    <StopIcon className="w-4 h-4" />
                  ) : (
                    <PlayIcon className="w-4 h-4" />
                  )}
                </Button>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">
                    {row.name || 'Untitled'}
                    {row.favorite && <span className="ml-2 text-amber-300" title="Favourite">★</span>}
                    {row.copies > 1 && (
                      <span className="ml-2 text-xs text-gray-500">{row.copies} copies</span>
                    )}
                  </span>
                  <span className="block truncate text-xs text-gray-500">
                    {[row.artist, row.album, row.year, row.playCount ? `played ${row.playCount}x` : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <span className="hidden shrink-0 gap-1 sm:flex">
                  {orderedGenres(row.genres, genre).slice(0, 2).map((g) => (
                    <Chip
                      key={g}
                      size="sm"
                      variant="flat"
                      className="cursor-pointer"
                      onClick={() => patchParams({ genre: g })}
                    >
                      {g}
                    </Chip>
                  ))}
                </span>
                <span className="w-12 shrink-0 text-right text-gray-400">
                  {formatRuntime(row.runtimeTicks)}
                </span>
                <Button
                  size="sm"
                  variant="light"
                  className="shrink-0"
                  isDisabled={cart.has(row.itemId) || cart.isFull}
                  onPress={() => addRow(row)}
                >
                  {cart.has(row.itemId) ? 'In cart' : 'Add'}
                </Button>
              </li>
            ))}
          </ul>

          {!busy && rows.length === 0 && index && !index.building && (
            <p className="py-10 text-center text-gray-400">
              {q || genre ? 'Nothing matches that.' : 'Start typing to find tracks.'}
            </p>
          )}
        </div>
      </div>

      <MixCartPanel />
    </div>
  );
}

export default BuildMixPage;
