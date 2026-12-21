/**
 * Recent pressings: the Listen bake history.
 *
 * A finished bake used to die with the tab, and an expired link looked exactly
 * like a failed one. Entries outlive their capability so a dead link can
 * explain itself and offer to press the same order again.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Button, Card, CardBody } from '@heroui/react';
import { useMixCart } from '../MixCartContext';

type LedgerTrack = {
  itemId: string;
  name: string | null;
  artist: string | null;
};

type Pressing = {
  id: string;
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

  const load = useCallback(() => {
    fetch('/listen/ledger/recent?limit=8')
      .then((response) => (response.ok ? response.json() : { pressings: [] }))
      .then((data: { pressings?: Pressing[] }) => {
        setPressings(Array.isArray(data.pressings) ? data.pressings : []);
      })
      .catch(() => setPressings([]));
  }, []);

  useEffect(load, [load]);

  if (pressings.length === 0) return null;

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
      <h2 className="text-lg font-semibold mb-1">Recent pressings</h2>
      <p className="text-sm text-gray-400 mb-3">
        Every bake is kept here, including the ones whose links have expired.
      </p>
      <Card className="bg-gray-800">
        <CardBody>
          <ul className="divide-y divide-gray-700">
            {pressings.map((pressing) => (
              <li key={pressing.id} className="py-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0">
                    <span className="block truncate">{pressing.label}</span>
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
                      <Button size="sm" variant="light" onPress={() => editOrder(pressing)}>
                        {pressing.status === 'live' ? 'Edit this order' : 'Press again'}
                      </Button>
                    )}
                  </span>
                </div>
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
        </CardBody>
      </Card>
    </section>
  );
}

export default RecentPressingsShelf;
