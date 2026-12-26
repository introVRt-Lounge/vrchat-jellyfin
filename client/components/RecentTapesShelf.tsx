/**
 * Recent tapes: the Listen bake history, and the named sets kept out of it.
 *
 * A finished bake used to die with the tab, and an expired link looked exactly
 * like a failed one. Entries outlive their capability so a dead link can
 * explain itself and offer to record the same order again. Naming a tape
 * ("sleep", "afterparty", "last Friday") keeps it past history pruning, and
 * recalling one records the same order through the ordinary bake path.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Button, Card, CardBody, Input } from '@heroui/react';
import { useMixCart } from '../MixCartContext';
import AlbumMintModal from './AlbumMintModal';

type LedgerTrack = {
  itemId: string;
  name: string | null;
  artist: string | null;
};

type Tape = {
  id: string;
  name: string | null;
  kind: string;
  label: string;
  requested: LedgerTrack[];
  recorded: LedgerTrack[];
  skipped: LedgerTrack[];
  visualize: boolean;
  crossfadeMs: number;
  proxyId: string | null;
  recordedAt: string;
  expiresAt: string | null;
  status: 'live' | 'expired' | 'revoked' | 'failed';
  error?: string;
};

function when(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const sameDay = date.toDateString() === new Date().toDateString();
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return sameDay ? `${time} today` : `${date.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

function lifeLabel(tape: Tape): string {
  if (tape.status === 'revoked') return 'Killed';
  if (tape.status === 'failed') return tape.error || 'Failed';
  if (tape.status === 'expired') return 'Expired';
  if (!tape.expiresAt) return 'Link live';
  const remainingMs = new Date(tape.expiresAt).getTime() - Date.now();
  if (!Number.isFinite(remainingMs)) return 'Link live';
  const hours = Math.round(remainingMs / 3_600_000);
  if (hours < 1) return 'Expires within the hour';
  if (hours < 48) return `Expires in ${hours} hours`;
  return `Expires ${when(tape.expiresAt)}`;
}

function RecentTapesShelf() {
  const cart = useMixCart();
  const [tapes, setTapes] = useState<Tape[]>([]);
  const [copied, setCopied] = useState('');
  const [namedOnly, setNamedOnly] = useState(false);
  const [naming, setNaming] = useState<{ id: string; value: string } | null>(null);
  const [recall, setRecall] = useState<Tape | null>(null);

  const load = useCallback(() => {
    const query = namedOnly ? '?limit=20&named=true' : '?limit=8';
    fetch(`/listen/ledger/recent${query}`)
      .then((response) => (response.ok ? response.json() : { tapes: [] }))
      .then((data: { tapes?: Tape[] }) => {
        setTapes(Array.isArray(data.tapes) ? data.tapes : []);
      })
      .catch(() => setTapes([]));
  }, [namedOnly]);

  useEffect(load, [load]);

  if (tapes.length === 0 && !namedOnly) return null;

  const saveName = async (id: string, value: string) => {
    await fetch(`/listen/ledger/${id}/name`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: value }),
    }).catch(() => undefined);
    setNaming(null);
    load();
  };

  const copyLink = async (tape: Tape) => {
    if (!tape.proxyId) return;
    const url = `${window.location.origin}/v/${tape.proxyId}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(tape.id);
      setTimeout(() => setCopied(''), 3000);
    } catch {
      window.prompt('Copy this play link', url);
    }
  };

  const revoke = async (tape: Tape) => {
    if (!tape.proxyId) return;
    await fetch(`/streams/${tape.proxyId}/revoke`, { method: 'POST' }).catch(() => undefined);
    load();
  };

  // The entry holds the order, so editing it is just refilling the cart.
  const editOrder = (tape: Tape) => {
    cart.addMany(
      (tape.requested ?? []).map((track) => ({
        itemId: track.itemId,
        name: track.name,
        artist: track.artist,
      })),
    );
  };

  return (
    <section className="mt-10 pt-8 border-t border-gray-800" aria-label="Recent tapes">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{namedOnly ? 'Named sets' : 'Recent tapes'}</h2>
        <Button size="sm" variant="light" onPress={() => setNamedOnly((only) => !only)}>
          {namedOnly ? 'Show all tapes' : 'Show named sets'}
        </Button>
      </div>
      <p className="text-sm text-gray-400 mb-3">
        {namedOnly
          ? 'Named sets are kept even after history rolls over. Recalling one records the same order again.'
          : 'Every bake is kept here, including the ones whose links have expired. Name one to keep it.'}
      </p>
      <Card className="bg-gray-800">
        <CardBody>
          {tapes.length === 0 ? (
            <p className="text-sm text-gray-400">
              No named sets yet. Name a tape below to keep it as a set.
            </p>
          ) : (
            <ul className="divide-y divide-gray-700">
              {tapes.map((tape) => (
                <li key={tape.id} className="py-2 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0">
                      <span className="block truncate">
                        {tape.name ? (
                          <>
                            <span className="font-medium">{tape.name}</span>
                            <span className="text-gray-500"> · {tape.label}</span>
                          </>
                        ) : (
                          tape.label
                        )}
                      </span>
                      <span className="block truncate text-xs text-gray-400">
                        {[
                          `${(tape.recorded?.length ?? 0)} ${
                            (tape.recorded?.length ?? 0) === 1 ? 'track' : 'tracks'
                          }`,
                          when(tape.recordedAt),
                          lifeLabel(tape),
                          tape.visualize ? 'visuals' : null,
                          tape.crossfadeMs > 0 ? 'crossfaded' : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-wrap gap-1">
                      {tape.status === 'live' && (
                        <>
                          <Button size="sm" variant="light" onPress={() => copyLink(tape)}>
                            {copied === tape.id ? 'Copied' : 'Copy link'}
                          </Button>
                          <Button
                            size="sm"
                            variant="light"
                            color="danger"
                            onPress={() => revoke(tape)}
                          >
                            Kill
                          </Button>
                        </>
                      )}
                      {(tape.requested?.length ?? 0) > 0 && (
                        <>
                          <Button size="sm" variant="light" onPress={() => editOrder(tape)}>
                            Edit this order
                          </Button>
                          <Button size="sm" variant="flat" onPress={() => setRecall(tape)}>
                            {tape.status === 'live' ? 'Record again' : 'Record this set'}
                          </Button>
                        </>
                      )}
                      <Button
                        size="sm"
                        variant="light"
                        onPress={() =>
                          setNaming({ id: tape.id, value: tape.name || '' })
                        }
                      >
                        {tape.name ? 'Rename' : 'Name this set'}
                      </Button>
                    </span>
                  </div>

                  {naming?.id === tape.id && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Input
                        size="sm"
                        autoFocus
                        aria-label="Set name"
                        placeholder="sleep, afterparty, last Friday"
                        value={naming.value}
                        onValueChange={(value) => setNaming({ id: tape.id, value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void saveName(tape.id, naming.value);
                          if (e.key === 'Escape') setNaming(null);
                        }}
                        className="max-w-xs"
                      />
                      <Button
                        size="sm"
                        color="primary"
                        onPress={() => void saveName(tape.id, naming.value)}
                      >
                        Save
                      </Button>
                      {tape.name && (
                        <Button size="sm" variant="light" onPress={() => void saveName(tape.id, '')}>
                          Remove name
                        </Button>
                      )}
                      <Button size="sm" variant="light" onPress={() => setNaming(null)}>
                        Cancel
                      </Button>
                    </div>
                  )}

                  {(tape.skipped?.length ?? 0) > 0 && (
                    <p className="mt-1 text-xs text-amber-300">
                      Recorded without{' '}
                      {(tape.skipped ?? []).map((track) => `"${track.name || 'Untitled'}"`).join(', ')} —
                      silence.
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>

      {/* Recall mints the same kind of capability as any other mix bake. */}
      <AlbumMintModal
        isOpen={Boolean(recall)}
        onClose={() => {
          setRecall(null);
          load();
        }}
        albumId={recall?.id || 'named-set'}
        albumName={recall?.name || recall?.label || 'Set'}
        trackCount={recall?.requested.length || 0}
        streamPath="/listen/cart/stream"
        heading={recall?.name ? `Record "${recall.name}"` : 'Record this set'}
        bakeBody={{ trackIds: (recall?.requested || []).map((track) => track.itemId) }}
        initialTracks={(recall?.requested || []).map((track) => ({
          itemId: track.itemId,
          name: track.name,
          artist: track.artist,
        }))}
      />
    </section>
  );
}

export default RecentTapesShelf;
