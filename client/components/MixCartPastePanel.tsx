/**
 * Paste a written tracklist into the mix cart.
 * Most hand-picked sets already exist as text somewhere, so matching a pasted
 * list beats clicking twenty tracks together. Unmatched lines are reported
 * rather than silently dropped.
 */

import React, { useState } from 'react';
import { Button, Textarea } from '@heroui/react';
import { useMixCart } from '../MixCartContext';

type ResolvedCart = {
  tracks?: Array<{
    itemId: string;
    name: string | null;
    artist: string | null;
    albumId?: string | null;
    runtimeTicks?: number | null;
  }>;
  unmatched?: string[];
  error?: string;
};

function MixCartPastePanel({ libraryId }: { libraryId?: string }) {
  const cart = useMixCart();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unmatched, setUnmatched] = useState<string[]>([]);
  const [added, setAdded] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);

  const resolve = async (body?: string) => {
    const payload = body ?? text;
    setLoading(true);
    setError(null);
    setUnmatched([]);
    setAdded(null);
    try {
      const response = await fetch('/listen/cart/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: payload, libraryId }),
      });
      const data = (await response.json().catch(() => ({}))) as ResolvedCart;
      if (!response.ok) throw new Error(data.error || 'Could not read that tracklist');
      const tracks = Array.isArray(data.tracks) ? data.tracks : [];
      cart.addMany(
        tracks.map((track) => ({
          itemId: track.itemId,
          name: track.name,
          artist: track.artist,
          albumId: track.albumId ?? null,
          runtimeTicks: track.runtimeTicks ?? null,
        })),
      );
      setAdded(tracks.length);
      setUnmatched(Array.isArray(data.unmatched) ? data.unmatched : []);
      if (tracks.length) setText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read that tracklist');
    } finally {
      setLoading(false);
    }
  };

  /** A dropped or picked playlist is just text; the server tells M3U from prose. */
  const importFile = async (file: File | undefined | null) => {
    if (!file) return;
    try {
      const body = await file.text();
      if (!body.trim()) {
        setError('That playlist file is empty');
        return;
      }
      await resolve(body);
    } catch {
      setError('Could not read that playlist file');
    }
  };

  if (!open) {
    return (
      <Button className="mt-4" variant="bordered" onPress={() => setOpen(true)}>
        Paste or import a tracklist
      </Button>
    );
  }

  return (
    <section
      className={`mt-4 max-w-xl rounded border p-3 ${
        dragging ? 'border-blue-500 bg-blue-950/30' : 'border-gray-700'
      }`}
      aria-label="Paste a tracklist"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void importFile(e.dataTransfer.files?.[0]);
      }}
    >
      <p className="text-sm text-gray-300 mb-2">
        One track per line, "Artist - Title". Set-list numbering and timestamps are ignored. An
        exported <code>.m3u</code> playlist works too — drop it here, pick a file, or paste its
        contents.
      </p>
      <Textarea
        aria-label="Tracklist"
        minRows={4}
        value={text}
        onValueChange={setText}
        placeholder={'Burial - Archangel\n02. Boards of Canada - Roygbiv [04:12]'}
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          color="primary"
          isLoading={loading}
          isDisabled={!text.trim()}
          onPress={() => resolve()}
        >
          Add to mix cart
        </Button>
        <label className="inline-flex">
          <input
            type="file"
            accept=".m3u,.m3u8,audio/x-mpegurl,application/vnd.apple.mpegurl,text/plain"
            className="sr-only"
            aria-label="Import a playlist file"
            onChange={(e) => {
              void importFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <span className="cursor-pointer rounded border border-gray-600 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-800">
            Import a playlist file
          </span>
        </label>
        <Button size="sm" variant="light" onPress={() => setOpen(false)}>
          Close
        </Button>
      </div>
      {added != null && (
        <p className="mt-2 text-sm text-green-400">
          Added {added} {added === 1 ? 'track' : 'tracks'} to the mix cart.
        </p>
      )}
      {unmatched.length > 0 && (
        <div className="mt-2 text-sm text-amber-300">
          <p>Not in this library:</p>
          <ul className="list-disc pl-5">
            {unmatched.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {error && (
        <p className="mt-2 text-sm text-red-400" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export default MixCartPastePanel;
