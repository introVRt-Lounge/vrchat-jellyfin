/**
 * Recent pressings: the Listen bake history, and the named sets kept out of it.
 *
 * A finished bake used to die with the tab, and an expired link looked exactly
 * like a failed one. Entries outlive their capability so a dead link can
 * explain itself and offer to press the same order again. Naming a pressing
 * ("sleep", "afterparty", "last Friday") keeps it past history pruning, and
 * recalling one presses the same order through the ordinary bake path.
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

type Pressing = {
  id: string;
  name: string | null;
  kind: string;
  label: string;
  requested: LedgerTrack[];
  pressed: LedgerTrack[];
  skipped: LedgerTrack[];
  visualize: boolean;
  crossfadeMs: number;
  proxyId: string | null;
  pressedAt: string;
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

function lifeLabel(pressing: Pressing): string {
  if (pressing.status === 'revoked') return 'Killed';
  if (pressing.status === 'failed') return pressing.error || 'Failed';
  if (pressing.status === 'expired') return 'Expired';
  if (!pressing.expiresAt) return 'Link live';
  const remainingMs = new Date(pressing.expiresAt).getTime() - Date.now();
  if (!Number.isFinite(remainingMs)) return 'Link live';
  const hours = Math.round(remainingMs / 3_600_000);
  if (hours < 1) return 'Expires within the hour';
  if (hours < 48) return `Expires in ${hours} hours`;
  return `Expires ${when(pressing.expiresAt)}`;
}

function RecentPressingsShelf() {
  const cart = useMixCart();
  const [pressings, setPressings] = useState<Pressing[]>([]);
  const [copied, setCopied] = useState('');
  const [namedOnly, setNamedOnly] = useState(false);
  const [naming, setNaming] = useState<{ id: string; value: string } | null>(null);
  const [recall, setRecall] = useState<Pressing | null>(null);

  const load = useCallback(() => {
    const query = namedOnly ? '?limit=20&named=true' : '?limit=8';
    fetch(`/listen/ledger/recent${query}`)
      .then((response) => (response.ok ? response.json() : { pressings: [] }))
      .then((data: { pressings?: Pressing[] }) => {
        setPressings(Array.isArray(data.pressings) ? data.pressings : []);
      })
      .catch(() => setPressings([]));
  }, [namedOnly]);

  useEffect(load, [load]);

  if (pressings.length === 0 && !namedOnly) return null;

  const saveName = async (id: string, value: string) => {
    await fetch(`/listen/ledger/${id}/name`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: value }),
    }).catch(() => undefined);
    setNaming(null);
    load();
  };

  const copyLink = async (pressing: Pressing) => {
    if (!pressing.proxyId) return;
    const url = `${window.location.origin}/v/${pressing.proxyId}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(pressing.id);
      setTimeout(() => setCopied(''), 3000);
    } catch {
      window.prompt('Copy this play link', url);
    }
  };

  const revoke = async (pressing: Pressing) => {
    if (!pressing.proxyId) return;
    await fetch(`/streams/${pressing.proxyId}/revoke`, { method: 'POST' }).catch(() => undefined);
    load();
  };

  // The entry holds the order, so editing it is just refilling the cart.
  const editOrder = (pressing: Pressing) => {
    cart.addMany(
      pressing.requested.map((track) => ({
        itemId: track.itemId,
        name: track.name,
        artist: track.artist,
      })),
    );
  };

  return (
    <section className="mt-10 pt-8 border-t border-gray-800" aria-label="Recent pressings">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{namedOnly ? 'Named sets' : 'Recent pressings'}</h2>
        <Button size="sm" variant="light" onPress={() => setNamedOnly((only) => !only)}>
          {namedOnly ? 'Show all pressings' : 'Show named sets'}
        </Button>
      </div>
      <p className="text-sm text-gray-400 mb-3">
        {namedOnly
          ? 'Named sets are kept even after history rolls over. Recalling one presses the same order again.'
          : 'Every bake is kept here, including the ones whose links have expired. Name one to keep it.'}
      </p>
      <Card className="bg-gray-800">
        <CardBody>
          {pressings.length === 0 ? (
            <p className="text-sm text-gray-400">
              No named sets yet. Name a pressing below to keep it as a set.
            </p>
          ) : (
            <ul className="divide-y divide-gray-700">
              {pressings.map((pressing) => (
                <li key={pressing.id} className="py-2 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0">
                      <span className="block truncate">
                        {pressing.name ? (
                          <>
                            <span className="font-medium">{pressing.name}</span>
                            <span className="text-gray-500"> · {pressing.label}</span>
                          </>
                        ) : (
                          pressing.label
                        )}
                      </span>
                      <span className="block truncate text-xs text-gray-400">
                        {[
                          `${pressing.pressed.length} ${
                            pressing.pressed.length === 1 ? 'track' : 'tracks'
                          }`,
                          when(pressing.pressedAt),
                          lifeLabel(pressing),
                          pressing.visualize ? 'visuals' : null,
                          pressing.crossfadeMs > 0 ? 'crossfaded' : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-wrap gap-1">
                      {pressing.status === 'live' && (
                        <>
                          <Button size="sm" variant="light" onPress={() => copyLink(pressing)}>
                            {copied === pressing.id ? 'Copied' : 'Copy link'}
                          </Button>
                          <Button
                            size="sm"
                            variant="light"
                            color="danger"
                            onPress={() => revoke(pressing)}
                          >
                            Kill
                          </Button>
                        </>
                      )}
                      {pressing.requested.length > 0 && (
                        <>
                          <Button size="sm" variant="light" onPress={() => editOrder(pressing)}>
                            Edit this order
                          </Button>
                          <Button size="sm" variant="flat" onPress={() => setRecall(pressing)}>
                            {pressing.status === 'live' ? 'Press again' : 'Press this set'}
                          </Button>
                        </>
                      )}
                      <Button
                        size="sm"
                        variant="light"
                        onPress={() =>
                          setNaming({ id: pressing.id, value: pressing.name || '' })
                        }
                      >
                        {pressing.name ? 'Rename' : 'Name this set'}
                      </Button>
                    </span>
                  </div>

                  {naming?.id === pressing.id && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Input
                        size="sm"
                        autoFocus
                        aria-label="Set name"
                        placeholder="sleep, afterparty, last Friday"
                        value={naming.value}
                        onValueChange={(value) => setNaming({ id: pressing.id, value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void saveName(pressing.id, naming.value);
                          if (e.key === 'Escape') setNaming(null);
                        }}
                        className="max-w-xs"
                      />
                      <Button
                        size="sm"
                        color="primary"
                        onPress={() => void saveName(pressing.id, naming.value)}
                      >
                        Save
                      </Button>
                      {pressing.name && (
                        <Button size="sm" variant="light" onPress={() => void saveName(pressing.id, '')}>
                          Remove name
                        </Button>
                      )}
                      <Button size="sm" variant="light" onPress={() => setNaming(null)}>
                        Cancel
                      </Button>
                    </div>
                  )}

                  {pressing.skipped.length > 0 && (
                    <p className="mt-1 text-xs text-amber-300">
                      Pressed without{' '}
                      {pressing.skipped.map((track) => `"${track.name || 'Untitled'}"`).join(', ')} —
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
        heading={recall?.name ? `Press "${recall.name}"` : 'Press this set'}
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

export default RecentPressingsShelf;
