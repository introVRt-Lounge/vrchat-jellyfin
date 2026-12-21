/**
 * Mix cart dock: the running order, its count and total duration, and the one
 * button that bakes that order into a single capability URL.
 * Drag to reorder; the arrow buttons do the same thing from a keyboard.
 */

import React, { useState } from 'react';
import { Button, Card, CardBody } from '@heroui/react';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { formatRuntime } from '../formatRuntime';
import { useMixCart } from '../MixCartContext';
import AlbumMintModal from './AlbumMintModal';

function MixCartPanel() {
  const cart = useMixCart();
  const [collapsed, setCollapsed] = useState(false);
  const [bakeOpen, setBakeOpen] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);

  if (cart.count === 0) return null;

  // The order is the whole cart, so a link carries it - no server-side cart store.
  const copyCartLink = async () => {
    const ids = cart.tracks.map((track) => track.itemId).join(',');
    const link = `${window.location.origin}/listen?cart=${encodeURIComponent(ids)}`;
    try {
      await navigator.clipboard.writeText(link);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 3000);
    } catch {
      window.prompt('Copy this mix cart link', link);
    }
  };

  const totalLabel = formatRuntime(cart.totalTicks);
  const summary = `${cart.count} ${cart.count === 1 ? 'track' : 'tracks'}${
    totalLabel ? ` · ${totalLabel}` : ''
  }`;

  const dropOn = (index: number) => {
    if (dragIndex == null) return;
    cart.move(dragIndex, index);
    setDragIndex(null);
  };

  return (
    <>
      <aside
        aria-label="Mix cart"
        className="fixed bottom-4 right-4 z-40 w-80 max-w-[calc(100vw-2rem)]"
      >
        <Card className="bg-gray-900 border border-gray-700 shadow-xl">
          <CardBody className="gap-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="lounge-eyebrow">Mix cart</p>
                <p className="text-sm text-gray-300" data-testid="mix-cart-summary">
                  {summary}
                </p>
              </div>
              <Button
                isIconOnly
                size="sm"
                variant="light"
                aria-label={collapsed ? 'Expand mix cart' : 'Collapse mix cart'}
                onPress={() => setCollapsed((open) => !open)}
              >
                {collapsed ? (
                  <ChevronUpIcon className="w-4 h-4" />
                ) : (
                  <ChevronDownIcon className="w-4 h-4" />
                )}
              </Button>
            </div>

            {!collapsed && (
              <ol className="max-h-64 overflow-auto text-sm text-gray-300">
                {cart.tracks.map((track, index) => (
                  <li
                    key={track.itemId}
                    draggable
                    onDragStart={() => setDragIndex(index)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => dropOn(index)}
                    onDragEnd={() => setDragIndex(null)}
                    className={`flex items-center gap-2 rounded px-1 py-1 cursor-grab ${
                      dragIndex === index ? 'bg-gray-800' : ''
                    }`}
                  >
                    <span className="w-5 shrink-0 text-xs text-gray-500">{index + 1}.</span>
                    <span className="flex-1 min-w-0">
                      <span className="block truncate" title={track.name || 'Untitled'}>
                        {track.name || 'Untitled'}
                      </span>
                      <span className="block truncate text-xs text-gray-500">
                        {[track.artist, formatRuntime(track.runtimeTicks)]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center">
                      <Button
                        isIconOnly
                        size="sm"
                        variant="light"
                        aria-label={`Move ${track.name || 'track'} up`}
                        isDisabled={index === 0}
                        onPress={() => cart.move(index, index - 1)}
                      >
                        <ArrowUpIcon className="w-3 h-3" />
                      </Button>
                      <Button
                        isIconOnly
                        size="sm"
                        variant="light"
                        aria-label={`Move ${track.name || 'track'} down`}
                        isDisabled={index === cart.count - 1}
                        onPress={() => cart.move(index, index + 1)}
                      >
                        <ArrowDownIcon className="w-3 h-3" />
                      </Button>
                      <Button
                        isIconOnly
                        size="sm"
                        variant="light"
                        aria-label={`Remove ${track.name || 'track'} from mix cart`}
                        onPress={() => cart.remove(track.itemId)}
                      >
                        <XMarkIcon className="w-3 h-3" />
                      </Button>
                    </span>
                  </li>
                ))}
              </ol>
            )}

            <div className="flex items-center justify-between gap-2">
              <Button size="sm" variant="light" onPress={cart.clear}>
                Clear
              </Button>
              <Button size="sm" variant="light" onPress={copyCartLink}>
                {linkCopied ? 'Link copied' : 'Copy cart link'}
              </Button>
              <Button size="sm" color="primary" onPress={() => setBakeOpen(true)}>
                Bake this mix
              </Button>
            </div>
          </CardBody>
        </Card>
      </aside>

      <AlbumMintModal
        isOpen={bakeOpen}
        onClose={() => setBakeOpen(false)}
        albumId="mix-cart"
        albumName="Mix cart"
        trackCount={cart.count}
        streamPath="/listen/cart/stream"
        heading="Bake this mix"
        bakeBody={{ trackIds: cart.tracks.map((track) => track.itemId) }}
        initialTracks={cart.tracks.map((track) => ({
          itemId: track.itemId,
          name: track.name,
          artist: track.artist,
        }))}
      />
    </>
  );
}

export default MixCartPanel;
