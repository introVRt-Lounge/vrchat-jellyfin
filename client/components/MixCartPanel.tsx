/**
 * Mix cart: a summary bar that never holds rows, opening a full-screen editor.
 *
 * A bake is a print job, not a playlist - the order is free to rearrange until
 * one moment, then frozen, public, and expiring. So the editor leads with a
 * proof: cue times, the art as it will appear in-world, and whether this exact
 * order has already been recorded.
 */

import React, { useEffect, useState } from 'react';
import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from '@heroui/react';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowUturnLeftIcon,
  Bars3Icon,
  ChevronDoubleDownIcon,
  ChevronDoubleUpIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import {
  cueSheet,
  endsAt,
  formatOffsetMs,
  formatSpanMs,
  hasUnknownRuntime,
  CART_MAX_RUNTIME_MS,
} from '../../src/audio/listenCue';
import { useMixCart, type MixCartTrack } from '../MixCartContext';
import AlbumMintModal from './AlbumMintModal';

type ReuseState = {
  reused: boolean;
  proxyId?: string;
  recordedAt?: string;
  expiresAt?: string;
};

function clockTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function dayAndTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toLocaleDateString([], { weekday: 'long' })} ${clockTime(date)}`;
}

function coverUrl(track: MixCartTrack): string {
  const id = track.albumId || track.itemId;
  return `/img/${id}?imageType=Primary&maxWidth=160&maxHeight=160`;
}

function MixCartPanel() {
  const cart = useMixCart();
  const [editorOpen, setEditorOpen] = useState(false);
  const [bakeOpen, setBakeOpen] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  /** Touch path: tap a handle to pick up, tap a gap to drop. No sustained contact. */
  const [heldIndex, setHeldIndex] = useState<number | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [reuse, setReuse] = useState<ReuseState | null>(null);

  const ids = cart.tracks.map((track) => track.itemId);
  const idKey = ids.join(',');

  // Answer "already recorded?" before the record button, not after it.
  useEffect(() => {
    if (!editorOpen || !idKey) {
      setReuse(null);
      return;
    }
    let cancelled = false;
    fetch(`/listen/cart/reuse?ids=${encodeURIComponent(idKey)}`)
      .then((response) => (response.ok ? response.json() : { reused: false }))
      .then((data: ReuseState) => {
        if (!cancelled) setReuse(data);
      })
      .catch(() => {
        if (!cancelled) setReuse(null);
      });
    return () => {
      cancelled = true;
    };
  }, [editorOpen, idKey]);

  if (cart.count === 0) return null;

  const rows = cueSheet(cart.tracks);
  const totalLabel = formatSpanMs(cart.totalMs);
  const endLabel = clockTime(endsAt(cart.totalMs));
  const approximate = hasUnknownRuntime(cart.tracks);
  const summary = `${cart.count} ${cart.count === 1 ? 'track' : 'tracks'} · ${totalLabel}`;

  const copyCartLink = async () => {
    const link = `${window.location.origin}/listen?cart=${encodeURIComponent(idKey)}`;
    try {
      await navigator.clipboard.writeText(link);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 3000);
    } catch {
      window.prompt('Copy this draft link', link);
    }
  };

  const dropOn = (index: number) => {
    const from = dragIndex ?? heldIndex;
    if (from == null) return;
    cart.move(from, index);
    setDragIndex(null);
    setHeldIndex(null);
  };

  const useExistingLink = async () => {
    if (!reuse?.proxyId) return;
    const url = `${window.location.origin}/v/${reuse.proxyId}`;
    try {
      await navigator.clipboard.writeText(url);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 3000);
    } catch {
      window.prompt('Copy this play link', url);
    }
  };

  return (
    <>
      {/* Keeps the fixed bar from covering the end of the page. */}
      <div className="h-20" aria-hidden="true" />
      {/* Summary bar: counts and one way in. Rows live in the editor. */}
      <aside
        aria-label="Mix cart"
        className="fixed bottom-0 inset-x-0 z-40 border-t border-gray-700 bg-gray-900/95 backdrop-blur px-3 py-2 sm:px-6"
      >
        <div className="mx-auto flex max-w-5xl items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="lounge-eyebrow">Mix cart</p>
            <p className="truncate text-sm text-gray-300" data-testid="mix-cart-summary">
              {summary}
            </p>
          </div>
          {cart.canUndo && (
            <Button
              size="sm"
              variant="light"
              startContent={<ArrowUturnLeftIcon className="w-4 h-4" />}
              onPress={cart.undo}
            >
              Undo
            </Button>
          )}
          <Button size="sm" color="primary" onPress={() => setEditorOpen(true)}>
            Review &amp; record
          </Button>
        </div>
      </aside>

      <Modal isOpen={editorOpen} onClose={() => setEditorOpen(false)} size="3xl" scrollBehavior="inside">
        <ModalContent>
          <ModalHeader className="flex-col items-start gap-1">
            <span>Review &amp; record</span>
            <span className="text-sm font-normal text-gray-400" data-testid="mix-cart-cue-summary">
              {summary}
              {' · '}
              {approximate
                ? 'some track lengths are unknown, so the end time is a guess'
                : `If you start now, it ends at ${endLabel}`}
            </span>
          </ModalHeader>
          <ModalBody>
            {reuse?.reused && reuse.expiresAt && (
              <div className="rounded border border-green-800 bg-green-950/40 p-3" role="status">
                <p className="text-sm text-green-200">
                  Already recorded{reuse.recordedAt ? ` on ${dayAndTime(reuse.recordedAt)}` : ''}. Link
                  works until {dayAndTime(reuse.expiresAt)}.
                </p>
                <Button className="mt-2" size="sm" color="success" onPress={useExistingLink}>
                  {linkCopied ? 'Link copied' : 'Use that link'}
                </Button>
              </div>
            )}

            {cart.isOverRuntime && (
              <p className="text-sm text-amber-300" role="alert">
                This set runs {totalLabel}, past the {formatSpanMs(CART_MAX_RUNTIME_MS)} ceiling for
                one bake. Trim it before recording.
              </p>
            )}

            {/* Contact sheet: the exact stills, in order, as the room will see them. */}
            <div>
              <p className="text-sm text-gray-400 mb-2">Cover art, in order</p>
              <div className="flex gap-2 overflow-x-auto pb-1" aria-label="Cover art contact sheet">
                {cart.tracks.map((track) => (
                  <img
                    key={track.itemId}
                    src={coverUrl(track)}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    fetchPriority="low"
                    className="h-14 w-14 shrink-0 rounded bg-gray-800 object-cover"
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.visibility = 'hidden';
                    }}
                  />
                ))}
              </div>
            </div>

            <ol className="divide-y divide-gray-800 text-sm text-gray-300">
              {cart.tracks.map((track, index) => (
                <li
                  key={track.itemId}
                  draggable
                  onDragStart={() => setDragIndex(index)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => dropOn(index)}
                  onDragEnd={() => setDragIndex(null)}
                  className={`flex items-center gap-2 py-2 ${
                    dragIndex === index || heldIndex === index ? 'bg-gray-800' : ''
                  }`}
                >
                  <Button
                    isIconOnly
                    size="sm"
                    variant={heldIndex === index ? 'solid' : 'light'}
                    aria-label={
                      heldIndex === index
                        ? `Put down ${track.name || 'track'}`
                        : `Pick up ${track.name || 'track'}`
                    }
                    className="cursor-grab"
                    onPress={() => setHeldIndex(heldIndex === index ? null : index)}
                  >
                    <Bars3Icon className="w-4 h-4" />
                  </Button>
                  <span className="w-14 shrink-0 font-mono text-xs text-gray-500">
                    {formatOffsetMs(rows[index].startMs)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{track.name || 'Untitled'}</span>
                    <span className="block truncate text-xs text-gray-500">
                      {[track.artist, formatSpanMs(rows[index].durationMs)]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  {heldIndex != null && heldIndex !== index ? (
                    <Button size="sm" variant="flat" onPress={() => dropOn(index)}>
                      Drop here
                    </Button>
                  ) : (
                    <span className="flex shrink-0 items-center">
                      <Button
                        isIconOnly
                        size="sm"
                        variant="light"
                        aria-label={`Move ${track.name || 'track'} to the top`}
                        isDisabled={index === 0}
                        onPress={() => cart.move(index, 0)}
                      >
                        <ChevronDoubleUpIcon className="w-3 h-3" />
                      </Button>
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
                        aria-label={`Move ${track.name || 'track'} to the end`}
                        isDisabled={index === cart.count - 1}
                        onPress={() => cart.move(index, cart.count - 1)}
                      >
                        <ChevronDoubleDownIcon className="w-3 h-3" />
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
                  )}
                </li>
              ))}
            </ol>

            <p className="text-xs text-gray-500">
              Reorder as much as you like now. Once recorded, the order cannot change - changing
              anything makes a new tape with a new link, and this draft stays editable.
            </p>
          </ModalBody>
          <ModalFooter className="flex-wrap justify-between gap-2">
            <span className="flex gap-2">
              <Button size="sm" variant="light" onPress={copyCartLink}>
                {linkCopied ? 'Link copied' : 'Copy draft link'}
              </Button>
              <Button size="sm" variant="light" onPress={cart.clear}>
                Clear
              </Button>
              {cart.canUndo && (
                <Button size="sm" variant="light" onPress={cart.undo}>
                  Undo
                </Button>
              )}
            </span>
            <Button
              color="primary"
              isDisabled={cart.isOverRuntime}
              onPress={() => {
                setEditorOpen(false);
                setBakeOpen(true);
              }}
            >
              Record this tape
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <AlbumMintModal
        isOpen={bakeOpen}
        onClose={() => setBakeOpen(false)}
        albumId="mix-cart"
        albumName="Mix cart"
        trackCount={cart.count}
        streamPath="/listen/cart/stream"
        heading="Record this tape"
        bakeBody={{ trackIds: ids }}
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
