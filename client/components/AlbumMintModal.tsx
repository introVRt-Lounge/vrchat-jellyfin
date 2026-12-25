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
  Progress,
  Checkbox,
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
  /** Merged into the bake POST body — the mix cart sends its running order here. */
  bakeBody?: Record<string, unknown>;
  /** Running order to show before the bake reports its own track rows. */
  initialTracks?: BakeTrack[];
}

type BakeTrack = {
  itemId: string;
  name: string | null;
  artist: string | null;
  stage?: string;
  percent?: number;
};

type BakeProgress = {
  phase?: string;
  percent?: number;
  label?: string;
};

const STAGE_LABEL: Record<string, string> = {
  waiting: 'Waiting',
  downloading: 'Downloading',
  checking: 'Checking audio',
  normalizing: 'Normalizing',
  ready: 'Ready to join',
  skipped: 'Skipped silence',
  joining: 'Joining',
  done: 'Joined',
};

/** TTL in clock terms. "24 hours" invites a link that dies mid-event. */
function expiryLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const sameDay = date.toDateString() === new Date().toDateString();
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return `${time} today`;
  return `${date.toLocaleDateString([], { weekday: 'long' })} ${time}`;
}

function stageLabel(track: BakeTrack): string {
  const stage = track.stage || 'waiting';
  const base = STAGE_LABEL[stage] || stage;
  if (stage === 'joining' && typeof track.percent === 'number') {
    return `${base} ${Math.max(0, Math.min(100, Math.round(track.percent)))}%`;
  }
  return base;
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
  bakeBody,
  initialTracks,
}: AlbumMintModalProps) {
  const [generatedUrl, setGeneratedUrl] = useState('');
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The track list failing to load is not the bake failing. They shared one
  // slot, so a dead preview read as a dead bake while the bake ran on fine.
  const [previewError, setPreviewError] = useState<string | null>(null);
  // A bake that finished without something you asked for is not an error, but
  // you still have to be told which thing you did not get.
  const [warning, setWarning] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [progress, setProgress] = useState<BakeProgress | null>(null);
  const [durations, setDurations] = useState<StreamDurationOption[]>([
    { id: '24h', label: '24 hours', hours: 24, extended: false },
  ]);
  const [ttlHours, setTtlHours] = useState(24);
  const [extendedGated, setExtendedGated] = useState(false);
  const [mixTracks, setMixTracks] = useState<BakeTrack[]>([]);
  const [mixSeed, setMixSeed] = useState('');
  const [mixCount, setMixCount] = useState(20);
  const [mixCanExtend, setMixCanExtend] = useState(false);
  const [mixMax, setMixMax] = useState(100);
  const [extending, setExtending] = useState(false);
  const [visualize, setVisualize] = useState(false);
  const [crossfade, setCrossfade] = useState(false);
  const [beatmatch, setBeatmatch] = useState(false);
  const [continuous, setContinuous] = useState(false);
  const [reorder, setReorder] = useState(true);
  const [proxyId, setProxyId] = useState('');
  const [revoking, setRevoking] = useState(false);
  const [revoked, setRevoked] = useState(false);

  const skipped = mixTracks.filter((track) => track.stage === 'skipped');

  const copyPlayLink = async () => {
    try {
      await navigator.clipboard.writeText(generatedUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
    } catch {
      window.prompt('Copy this play link', generatedUrl);
    }
  };

  /** A link pasted into the wrong room stays public until its TTL without this. */
  const killLink = async () => {
    if (!proxyId) return;
    setRevoking(true);
    try {
      const response = await fetch(`/streams/${proxyId}/revoke`, { method: 'POST' });
      if (!response.ok) throw new Error(`Revoke failed: ${response.status}`);
      setRevoked(true);
      setGeneratedUrl('');
      setProxyId('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not kill this link');
    } finally {
      setRevoking(false);
    }
  };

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
    setPreviewError(null);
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
    setPreviewError(null);
    setCopied(false);
    setProgress(null);
    setMixTracks(initialTracks || []);
    setMixCanExtend(false);
    setMixCount(20);
    setVisualize(false);
    setCrossfade(false);
    setBeatmatch(false);
    setContinuous(false);
    setReorder(true);
    setProxyId('');
    setRevoked(false);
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
        if (!cancelled) {
          setPreviewError(err instanceof Error ? err.message : 'Could not build this mix');
        }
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
      setPreviewError(err instanceof Error ? err.message : 'Could not extend this mix');
    } finally {
      setExtending(false);
    }
  };

  const handleBake = async () => {
    setWarning(null);
    setLoading(true);
    setError(null);
    setProgress({ phase: 'queued', percent: 0, label: 'Starting album bake…' });
    try {
      const response = await fetch(streamPath || `/albums/${albumId}/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          previewPath
            ? { ttlHours, seed: mixSeed, count: mixCount, visualize, crossfade, beatmatch, continuous, reorder, ...bakeBody }
            : { ttlHours, visualize, crossfade, beatmatch, continuous, reorder, ...bakeBody },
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
        if (status === 'ready' && typeof data.proxyId === 'string') {
          if (Array.isArray(data.tracks)) {
            setMixTracks(data.tracks as BakeTrack[]);
          }
          break;
        }
        if (status === 'failed') {
          throw new Error(
            (typeof data.error === 'string' && data.error) || 'Album bake failed',
          );
        }
        const rawProgress = data.progress;
        if (rawProgress && typeof rawProgress === 'object') {
          const p = rawProgress as BakeProgress;
          setProgress({
            phase: typeof p.phase === 'string' ? p.phase : status,
            percent: typeof p.percent === 'number' ? p.percent : 0,
            label: typeof p.label === 'string' ? p.label : 'Working…',
          });
        } else {
          setProgress({
            phase: status,
            percent: status === 'baking' ? 5 : 0,
            label: status === 'baking' ? 'Preparing tracks for the MP4…' : 'Queued…',
          });
        }
        if (Array.isArray(data.tracks)) {
          setMixTracks(data.tracks as BakeTrack[]);
        }
        await new Promise((r) => setTimeout(r, 800));
        const poll = await fetch(statusUrl);
        data = (await poll.json().catch(() => ({}))) as Record<string, unknown>;
        if (!poll.ok) {
          throw new Error(
            (typeof data.error === 'string' && data.error) ||
              `Album bake status failed: ${poll.status}`,
          );
        }
      }
      if (data.status !== 'ready' || typeof data.proxyId !== 'string') {
        throw new Error('Album bake timed out');
      }
      setWarning(typeof data.warning === 'string' && data.warning ? data.warning : null);
      const url = `${window.location.origin}/v/${data.proxyId}`;
      setGeneratedUrl(url);
      setProxyId(data.proxyId);
      setExpiresAt(typeof data.expiresAt === 'string' ? data.expiresAt : null);
      setProgress({ phase: 'ready', percent: 100, label: 'Ready' });
      if (Array.isArray(data.tracks)) {
        setMixTracks(data.tracks as BakeTrack[]);
      }
      if (navigator.clipboard) {
        try {
          await navigator.clipboard.writeText(url);
          setCopied(true);
          setTimeout(() => setCopied(false), 3000);
        } catch {
          // Keep the minted URL on screen when the clipboard is blocked.
        }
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
            <ol className="max-h-56 overflow-auto text-sm text-gray-300 space-y-1">
              {mixTracks.map((track, index) => (
                <li
                  key={track.itemId}
                  className={`flex items-start justify-between gap-3 rounded px-2 py-1 ${
                    track.stage === 'joining' ? 'bg-blue-950/60 text-blue-100' : ''
                  }`}
                >
                  <span>
                    {index + 1}. {track.artist ? `${track.artist} - ` : ''}
                    {track.name || 'Untitled'}
                  </span>
                  <span className="shrink-0 text-xs text-gray-400">{stageLabel(track)}</span>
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
          <Checkbox
            isSelected={visualize}
            onValueChange={setVisualize}
            size="sm"
            classNames={{ label: 'text-sm text-gray-200' }}
          >
            Add visualizations to this bake
          </Checkbox>
          {(mixTracks.length || trackCount) > 1 && (
            <Checkbox
              isSelected={crossfade}
              onValueChange={setCrossfade}
              size="sm"
              classNames={{ label: 'text-sm text-gray-200' }}
            >
              DJ join: crossfade tracks into one continuous set
            </Checkbox>
          )}
          {(mixTracks.length || trackCount) > 1 && crossfade && (
            <Checkbox
              isSelected={beatmatch}
              onValueChange={setBeatmatch}
              size="sm"
              className="ml-6"
              classNames={{ label: 'text-sm text-gray-200' }}
            >
              Beat-match tempos before the join
            </Checkbox>
          )}
          {(mixTracks.length || trackCount) > 1 && crossfade && (
            <Checkbox
              isSelected={continuous}
              onValueChange={setContinuous}
              size="sm"
              className="ml-6"
              classNames={{ label: 'text-sm text-gray-200' }}
            >
              Continuous mix: cut intros and outros, switch on a phrase
            </Checkbox>
          )}
          {(mixTracks.length || trackCount) > 2 && crossfade && continuous && (
            <Checkbox
              isSelected={reorder}
              onValueChange={setReorder}
              size="sm"
              className="ml-12"
              classNames={{ label: 'text-sm text-gray-200' }}
            >
              Let the mix choose the running order from key and tempo
            </Checkbox>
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
          {progress && (
            <div className="space-y-2">
              <Progress
                aria-label="Bake progress"
                value={Math.max(0, Math.min(100, progress?.percent ?? 0))}
                color="primary"
                showValueLabel
              />
              <p className="text-sm text-blue-300">{progress?.label}</p>
            </div>
          )}
          {previewError && (
            <p className="text-sm text-amber-400" role="status">
              Track list unavailable: {previewError}
              {progress ? ' — the bake is still running.' : ''}
            </p>
          )}
          {error && (
            <p className="text-sm text-red-400" role="alert">
              {error}
            </p>
          )}
          {/* The bake succeeded; it just could not do everything asked of it. */}
          {warning && (
            <p className="text-sm text-amber-400" role="status">
              {warning}
            </p>
          )}
          {/* A dropped track used to be a per-track stage that scrolled past. State the delta. */}
          {generatedUrl && skipped.length > 0 && (
            <p className="text-sm text-amber-300" role="status">
              Recorded without {skipped.map((track) => `"${track.name || 'Untitled'}"`).join(', ')} —{' '}
              {skipped.length === 1 ? 'it was' : 'they were'} silence. This tape has{' '}
              {mixTracks.length - skipped.length} of {mixTracks.length} tracks.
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
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button size="sm" color="primary" onPress={copyPlayLink}>
                  {copied ? 'Copied' : 'Copy play link'}
                </Button>
                <Button
                  size="sm"
                  variant="light"
                  color="danger"
                  isLoading={revoking}
                  onPress={killLink}
                >
                  Kill this link
                </Button>
              </div>
              {expiresAt && (
                <p className="text-xs text-gray-500 mt-2">
                  Anyone with this link can play it until {expiryLabel(expiresAt)}. After that it
                  stops working.
                </p>
              )}
              {revoked && (
                <p className="text-xs text-red-300 mt-1" role="status">
                  Link killed. The file is gone; record it again to make a new one.
                </p>
              )}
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
