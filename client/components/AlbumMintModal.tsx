import React, { useEffect, useState } from 'react';
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Select,
  SelectItem,
} from '@heroui/react';
import { fetchUiConfig, type StreamDurationOption } from '../uiConfig';

interface AlbumMintModalProps {
  isOpen: boolean;
  onClose: () => void;
  albumId: string;
  albumName: string;
  trackCount: number;
  streamPath?: string;
  heading?: string;
  previewPath?: string;
}

function AlbumMintModal({
  isOpen,
  onClose,
  albumId,
  albumName,
  trackCount,
  streamPath,
  heading,
  previewPath,
}: AlbumMintModalProps) {
  const [generatedUrl, setGeneratedUrl] = useState('');
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [durations, setDurations] = useState<StreamDurationOption[]>([
    { id: '24h', label: '24 hours', hours: 24, extended: false },
  ]);
  const [ttlHours, setTtlHours] = useState(24);
  const [extendedGated, setExtendedGated] = useState(false);
  const [mixTracks, setMixTracks] = useState<Array<{ itemId: string; name: string | null; artist: string | null }>>([]);
  const [mixSeed, setMixSeed] = useState('');
  const [mixCount, setMixCount] = useState(20);
  const [mixCanExtend, setMixCanExtend] = useState(false);
  const [mixMax, setMixMax] = useState(100);
  const [extending, setExtending] = useState(false);

  const loadMix = async (seed: string, count: number, cancelled: () => boolean) => {
    if (!previewPath) return;
    const url = `${previewPath}?seed=${encodeURIComponent(seed)}&count=${count}`;
    const response = await fetch(url);
    const data = (await response.json().catch(() => ({}))) as {
      tracks?: Array<{ itemId: string; name: string | null; artist: string | null }>;
      seed?: string;
      count?: number;
      canExtend?: boolean;
      max?: number;
      error?: string;
    };
    if (cancelled()) return;
    if (!response.ok || !Array.isArray(data.tracks)) {
      throw new Error(data.error || 'Could not build this mix');
    }
    setMixTracks(data.tracks);
    setMixSeed(typeof data.seed === 'string' ? data.seed : seed);
    setMixCount(typeof data.count === 'number' ? data.count : data.tracks.length);
    setMixCanExtend(Boolean(data.canExtend));
    if (typeof data.max === 'number') setMixMax(data.max);
  };

  useEffect(() => {
    if (!isOpen) return;
    setGeneratedUrl('');
    setExpiresAt(null);
    setError(null);
    setCopied(false);
    setProgress(null);
    setMixTracks([]);
    setMixCanExtend(false);
    setMixCount(20);
    let cancelled = false;
    fetchUiConfig().then((cfg) => {
      if (cancelled) return;
      setDurations(cfg.streamUrlDurations);
      setTtlHours(cfg.streamUrlDefaultHours);
      setExtendedGated(cfg.streamUrlExtendedRoleGated);
    });
    if (previewPath) {
      const seed = `mix${Math.random().toString(36).slice(2, 10)}`;
      setMixSeed(seed);
      loadMix(seed, 20, () => cancelled).catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not build this mix');
      });
    }
    return () => {
      cancelled = true;
    };
  }, [isOpen, albumId, previewPath]);

  const extendMix = async () => {
    if (!mixSeed || !mixCanExtend) return;
    setExtending(true);
    setError(null);
    try {
      await loadMix(mixSeed, mixCount + 20, () => false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not extend this mix');
    } finally {
      setExtending(false);
    }
  };

  const handleBake = async () => {
    setLoading(true);
    setError(null);
    setProgress('Starting album bake…');
    try {
      const response = await fetch(streamPath || `/albums/${albumId}/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          previewPath ? { ttlHours, seed: mixSeed, count: mixCount } : { ttlHours },
        ),
      });
      let data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok && response.status !== 202) {
        throw new Error(
          (typeof data.error === 'string' && data.error) ||
            `Album bake failed: ${response.status}`,
        );
      }
      const statusUrl =
        typeof data.statusUrl === 'string'
          ? data.statusUrl
          : `/albums/jobs/${String(data.jobId || '')}`;
      const deadline = Date.now() + 60 * 60 * 1000;
      while (Date.now() < deadline) {
        const status = typeof data.status === 'string' ? data.status : '';
        if (status === 'ready' && typeof data.proxyId === 'string') break;
        if (status === 'failed') {
          throw new Error(
            (typeof data.error === 'string' && data.error) || 'Album bake failed',
          );
        }
        setProgress(
          status === 'baking'
            ? 'Joining tracks into one MP4… wait until this says Ready before pasting.'
            : 'Queued…',
        );
        await new Promise((r) => setTimeout(r, 1500));
        const poll = await fetch(statusUrl);
        data = (await poll.json().catch(() => ({}))) as Record<string, unknown>;
        if (!poll.ok) {
          throw new Error(
            (typeof data.error === 'string' && data.error) ||
              `Album bake status failed: ${poll.status}`,
          );
        }
        if (Array.isArray(data.tracks)) {
          setMixTracks(
            data.tracks as Array<{ itemId: string; name: string | null; artist: string | null }>,
          );
        }
      }
      if (data.status !== 'ready' || typeof data.proxyId !== 'string') {
        throw new Error('Album bake timed out');
      }
      const url = `${window.location.origin}/v/${data.proxyId}`;
      setGeneratedUrl(url);
      setExpiresAt(typeof data.expiresAt === 'string' ? data.expiresAt : null);
      setProgress(null);
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 3000);
      }
    } catch (err) {
      console.error('Album mint failed:', err);
      setProgress(null);
      setError(err instanceof Error ? err.message : 'Album bake failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="lg">
      <ModalContent>
        <ModalHeader>{heading || 'Make one stream'}</ModalHeader>
        <ModalBody>
          <p className="text-gray-300">
            {albumName} · {mixTracks.length || trackCount}{' '}
            {(mixTracks.length || trackCount) === 1 ? 'track' : 'tracks'} joined into one MP4.
            The headset gets one URL, the same paste flow as movies.
          </p>
          {mixTracks.length > 0 && (
            <ol className="max-h-48 overflow-auto text-sm text-gray-300 list-decimal pl-5">
              {mixTracks.map((track) => (
                <li key={track.itemId}>
                  {track.artist ? `${track.artist} - ` : ''}
                  {track.name || 'Untitled'}
                </li>
              ))}
            </ol>
          )}
          {previewPath && mixCanExtend && !generatedUrl && (
            <div className="rounded border border-gray-700 p-3">
              <p className="text-sm text-gray-300">
                Add another 20 tracks to this mix? This mix can grow to {mixMax} tracks.
              </p>
              <Button className="mt-2" size="sm" variant="flat" isLoading={extending} onPress={extendMix}>
                Add another 20
              </Button>
            </div>
          )}
          <Select
            label="URL lifetime"
            selectedKeys={new Set([String(ttlHours)])}
            onSelectionChange={(keys) => {
              const first = Array.from(keys)[0];
              const hours = Number(first);
              if (Number.isFinite(hours)) setTtlHours(hours);
            }}
          >
            {durations.map((opt) => (
              <SelectItem key={String(opt.hours)} textValue={opt.label}>
                {opt.label}
                {opt.extended && extendedGated ? ' (admin)' : ''}
              </SelectItem>
            ))}
          </Select>
          {progress && <p className="text-sm text-blue-300">{progress}</p>}
          {error && (
            <p className="text-sm text-red-400" role="alert">
              {error}
            </p>
          )}
          {generatedUrl && (
            <div>
              <p className="text-sm text-gray-400 mb-1">Paste into the VRChat video player</p>
              <input
                className="w-full rounded bg-gray-900 px-3 py-2 text-sm"
                readOnly
                value={generatedUrl}
                aria-label="Album stream URL"
              />
              {expiresAt && (
                <p className="text-xs text-gray-500 mt-1">Expires {expiresAt}</p>
              )}
              {copied && <p className="text-xs text-green-400 mt-1">Copied</p>}
            </div>
          )}
        </ModalBody>
        <ModalFooter>
          <Button variant="light" onPress={onClose}>
            Close
          </Button>
          <Button color="primary" isLoading={loading} onPress={handleBake}>
            {generatedUrl ? 'Bake again' : 'Make one stream'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

export default AlbumMintModal;
