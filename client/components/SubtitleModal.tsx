import React, { useState, useEffect } from 'react';
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  RadioGroup,
  Radio,
  Select,
  SelectItem,
} from '@heroui/react';
import { isFanoutCinemaReady } from '../fanoutCinema';
import { useSiteConfig } from '../SiteConfigContext';
import { resetShareMode, type ShareMode } from '../../src/webserver/shareMode';
import { fetchUiConfig, type StreamDurationOption } from '../uiConfig';

interface Subtitle {
  index: number;
  language: string;
}

interface MediaSourceOption {
  id: string | null;
  label: string;
  sizeBytes: number | null;
  container: string | null;
  subtitles: Subtitle[];
}

interface SubtitleModalProps {
  isOpen: boolean;
  onClose: () => void;
  itemId: string;
  itemName: string;
  subtitles: Subtitle[];
}

/** VRChat only: 1–2 → proxy; 3+ → OCI HLS fan-out. */
type AudienceSize = 'friends' | 'group';

function formatSize(bytes: number | null): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return null;
  const gib = bytes / (1024 * 1024 * 1024);
  if (gib >= 1) return `${gib.toFixed(1)} GiB`;
  return `${Math.round(bytes / (1024 * 1024))} MiB`;
}

function sourceKey(source: MediaSourceOption, index: number): string {
  return source.id || `default-${index}`;
}

function languageLabel(language: string): string {
  if (!language || language === 'Unknown') return 'Unknown language';
  return language;
}

function AudienceFlowDiagram() {
  return (
    <pre
      className="mt-3 overflow-x-auto rounded bg-gray-900/80 p-3 text-[11px] leading-relaxed text-gray-300 font-mono"
      aria-hidden="true"
    >{`Just you + a friend (1–2)
  you ──mint──▶ /v/… proxy ──▶ headset(s)
                 (TTL you pick)

Group (3+)
  you ──mint──▶ bake full VOD ──▶ Object Storage
                                  │
              ┌───────────────────┼───────────────────┐
              ▼                   ▼                   ▼
           headset            headset             headset
           (same playlist; paste only when Ready)`}</pre>
  );
}

function SubtitleModal({
  isOpen,
  onClose,
  itemId,
  itemName,
  subtitles: subtitlesProp = [],
}: SubtitleModalProps) {
  const site = useSiteConfig();
  const vrchatMint = site.features.vrchatMint;
  const playLabel = site.playTogetherLabel;
  const [shareMode, setShareMode] = useState<ShareMode | null>(() =>
    resetShareMode(vrchatMint),
  );
  const [selectedSubtitleIndex, setSelectedSubtitleIndex] = useState<number | null>(null);
  const [subtitleChosen, setSubtitleChosen] = useState(false);
  const [generatedUrl, setGeneratedUrl] = useState<string>('');
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [durations, setDurations] = useState<StreamDurationOption[]>([
    { id: '24h', label: '24 hours', hours: 24, extended: false },
  ]);
  const [ttlHours, setTtlHours] = useState(24);
  const [extendedGated, setExtendedGated] = useState(false);
  const [fanoutEnabled, setFanoutEnabled] = useState(false);
  const [fanoutMaxSeconds, setFanoutMaxSeconds] = useState(120);
  const [audience, setAudience] = useState<AudienceSize>('friends');
  const [subtitles, setSubtitles] = useState<Subtitle[]>([]);
  const [mediaSources, setMediaSources] = useState<MediaSourceOption[]>([]);
  const [selectedSourceKey, setSelectedSourceKey] = useState<string>('');
  const [loadingSubtitles, setLoadingSubtitles] = useState(false);
  const [fanoutProgress, setFanoutProgress] = useState<string | null>(null);
  const [watchTogether, setWatchTogether] = useState<{
    joinUrl: string | null;
    hostUrl: string;
    sessionId: string;
    joinReady: boolean;
    prepareLabel?: string;
  } | null>(null);
  const [watchLoading, setWatchLoading] = useState(false);

  const useFanout = fanoutEnabled && audience === 'group';
  const selectedSource =
    mediaSources.find((s, i) => sourceKey(s, i) === selectedSourceKey) ||
    mediaSources[0] ||
    null;

  useEffect(() => {
    if (!isOpen) return;
    // FriendPlay has no destination radio — keep watchTogether selected or the
    // form (subtitles / TTL / Start) never mounts. Lounge still starts at null.
    setShareMode(resetShareMode(vrchatMint));
    setSelectedSubtitleIndex(null);
    setSubtitleChosen(false);
    setGeneratedUrl('');
    setExpiresAt(null);
    setError(null);
    setCopied(false);
    setFanoutProgress(null);
    setWatchTogether(null);
    setAudience('friends');
    setSubtitles(subtitlesProp.length ? subtitlesProp : []);
    setMediaSources([]);
    setSelectedSourceKey('');
    let cancelled = false;
    fetchUiConfig().then((cfg) => {
      if (cancelled) return;
      setDurations(cfg.streamUrlDurations);
      setTtlHours(cfg.streamUrlDefaultHours);
      setExtendedGated(cfg.streamUrlExtendedRoleGated);
      setFanoutEnabled(cfg.ociHlsFanoutEnabled);
      setFanoutMaxSeconds(cfg.ociHlsMaxSeconds);
    });
    setLoadingSubtitles(true);
    fetch(`/items/${itemId}/details`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load item details: ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (cancelled) return;
        const sourcesRaw = Array.isArray(data?.mediaSources) ? data.mediaSources : [];
        const sources: MediaSourceOption[] = sourcesRaw.map(
          (s: MediaSourceOption, i: number) => ({
            id: s?.id ?? null,
            label: s?.label || `Version ${i + 1}`,
            sizeBytes: typeof s?.sizeBytes === 'number' ? s.sizeBytes : null,
            container: s?.container ?? null,
            subtitles: Array.isArray(s?.subtitles)
              ? s.subtitles.map((t: Subtitle) => ({
                  index: t.index,
                  language: t.language || 'Unknown',
                }))
              : [],
          }),
        );
        setMediaSources(sources);
        if (sources.length > 0) {
          setSelectedSourceKey(sourceKey(sources[0], 0));
          setSubtitles(sources[0].subtitles);
        } else {
          const rows = Array.isArray(data?.subtitles) ? data.subtitles : [];
          setSubtitles(
            rows.map((s: Subtitle) => ({
              index: s.index,
              language: s.language || 'Unknown',
            })),
          );
        }
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('Error loading item details:', err);
      })
      .finally(() => {
        if (!cancelled) setLoadingSubtitles(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, itemId, vrchatMint]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!selectedSource) return;
    setSubtitles(selectedSource.subtitles);
    setSelectedSubtitleIndex(null);
    setSubtitleChosen(false);
    setGeneratedUrl('');
  }, [selectedSourceKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const mintVrchatLink = async () => {
    setLoading(true);
    setError(null);
    setFanoutProgress(null);

    const mediaSourceId = selectedSource?.id || undefined;
    const subtitleIndex = subtitleChosen ? selectedSubtitleIndex : null;

    try {
      if (useFanout) {
        setFanoutProgress('Starting group bake…');
        const response = await fetch(`/i/${itemId}/fanout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            subtitleStreamIndex: subtitleIndex,
            mediaSourceId,
          }),
        });

        const accepted = await response.json().catch(() => ({}));
        if (!response.ok && response.status !== 202) {
          throw new Error(accepted.error || `Fan-out publish failed: ${response.status}`);
        }

        let data = accepted as Record<string, unknown>;
        const needsPoll =
          response.status === 202 || (!data.playlistUrl && Boolean(data.jobId));
        if (needsPoll) {
          const statusUrl =
            typeof data.statusUrl === 'string'
              ? data.statusUrl
              : `/i/fanout/${String(data.jobId || '')}`;
          const deadline = Date.now() + 6 * 60 * 60 * 1000;
          while (Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 2000));
            const poll = await fetch(statusUrl);
            data = (await poll.json().catch(() => ({}))) as Record<string, unknown>;
            if (!poll.ok) {
              throw new Error(
                (typeof data.error === 'string' && data.error) ||
                  `Fan-out status failed: ${poll.status}`,
              );
            }
            if (data.status === 'failed') {
              throw new Error(
                (typeof data.error === 'string' && data.error) || 'Fan-out bake failed',
              );
            }
            const status = typeof data.status === 'string' ? data.status : '';
            if (status === 'playable') {
              setFanoutProgress(
                'Encoding continues… waiting for the full seekable movie before copying the link.',
              );
            } else if (
              status === 'baking' ||
              status === 'queued' ||
              status === 'publishing'
            ) {
              setFanoutProgress(`Group bake: ${status}…`);
            }
            if (isFanoutCinemaReady(status) && typeof data.playlistUrl === 'string') {
              break;
            }
          }
        }

        const url = typeof data.playlistUrl === 'string' ? data.playlistUrl : '';
        if (!url) {
          throw new Error('Fan-out publish returned no playlist URL');
        }
        if (needsPoll && !isFanoutCinemaReady(String(data.status || ''))) {
          throw new Error(
            'Group bake timed out before the seekable VOD playlist was ready',
          );
        }

        setFanoutProgress(null);
        setGeneratedUrl(url);
        setExpiresAt(null);

        if (navigator.clipboard) {
          await navigator.clipboard.writeText(url);
          setCopied(true);
          setTimeout(() => setCopied(false), 3000);
        }
        return;
      }

      const response = await fetch(`/i/${itemId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subtitleStreamIndex: subtitleIndex,
          ttlHours,
          mediaSourceId,
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || `Failed to create proxy: ${response.status}`);
      }

      const proxyId = data.id;
      const url = `${window.location.origin}/v/${proxyId}`;

      setGeneratedUrl(url);
      setExpiresAt(typeof data.expiresAt === 'string' ? data.expiresAt : null);

      if (navigator.clipboard) {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 3000);
      }
    } catch (err) {
      console.error('Error creating proxy:', err);
      setFanoutProgress(null);
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to generate streaming URL. Please try again.',
      );
    } finally {
      setLoading(false);
    }
  };

  const startWatchTogether = async () => {
    setWatchLoading(true);
    setError(null);
    setWatchTogether(null);
    try {
      const mediaSourceId = selectedSource?.id || undefined;
      const response = await fetch('/api/watch-together', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId,
          title: itemName,
          ttlHours,
          mediaSourceId,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || `Watch Together failed: ${response.status}`);
      }
      const hostUrl = `${window.location.origin}${data.hostPath}`;
      const sessionId = String(data.id || '');
      const joinReady = Boolean(data.joinReady && data.joinPath);
      setWatchTogether({
        joinUrl: joinReady
          ? `${window.location.origin}${data.joinPath}`
          : null,
        hostUrl,
        sessionId,
        joinReady,
        prepareLabel: data.prepare?.label,
      });
      window.open(hostUrl, '_blank');
    } catch (err) {
      console.error('Watch Together create failed:', err);
      setError(
        err instanceof Error ? err.message : 'Failed to start Watch Together',
      );
    } finally {
      setWatchLoading(false);
    }
  };

  useEffect(() => {
    if (!watchTogether?.sessionId || watchTogether.joinReady) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch(
          `/api/watch-together/${encodeURIComponent(watchTogether.sessionId)}`,
        );
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        const joinReady = Boolean(data.joinReady && data.joinPath);
        setWatchTogether((prev) =>
          prev
            ? {
                ...prev,
                joinReady,
                joinUrl: joinReady
                  ? `${window.location.origin}${data.joinPath}`
                  : null,
                prepareLabel: data.prepare?.label || prev.prepareLabel,
              }
            : prev,
        );
        if (joinReady && navigator.clipboard && data.joinPath) {
          const url = `${window.location.origin}${data.joinPath}`;
          await navigator.clipboard.writeText(url);
          setCopied(true);
          setTimeout(() => setCopied(false), 3000);
        }
      } catch {
        /* ignore poll errors */
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), 2500);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [watchTogether?.sessionId, watchTogether?.joinReady]);

  const copyToClipboard = async () => {
    if (generatedUrl && navigator.clipboard) {
      await navigator.clipboard.writeText(generatedUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
    }
  };

  const expiresLabel = expiresAt
    ? new Date(expiresAt).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : null;

  const subtitleSelectValue =
    !subtitleChosen
      ? ''
      : selectedSubtitleIndex == null
        ? 'none'
        : String(selectedSubtitleIndex);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="lg"
      scrollBehavior="inside"
      classNames={{
        base: 'max-h-[min(92dvh,56rem)]',
        body: 'min-h-0',
      }}
    >
      <ModalContent>
        <ModalHeader>
          <h2 className="text-xl font-bold">Share</h2>
        </ModalHeader>

        <ModalBody>
          <div className="mb-2 shrink-0">
            <h3 className="font-semibold">{itemName}</h3>
            {loadingSubtitles && (
              <p className="text-xs text-gray-500 mt-1">Loading versions and tracks…</p>
            )}
          </div>

          {/* Result: VRChat mint done */}
          {shareMode === 'vrchat' && generatedUrl ? (
            <div className="space-y-4">
              <div className="p-4 bg-green-900/20 border border-green-600 rounded-lg">
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-green-400">✓</span>
                  <span className="font-medium text-green-400">
                    {copied ? 'Copied to clipboard!' : 'VRChat link ready'}
                  </span>
                </div>
                <p className="text-sm text-gray-300 mb-3">
                  Paste into VRChat. If the player has Video vs Stream, pick Stream.
                  {useFanout
                    ? ' Start after the bake shows Ready so scrub works.'
                    : ''}
                </p>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={generatedUrl}
                    readOnly
                    className="flex-1 px-3 py-2 bg-gray-800 border border-gray-600 rounded text-sm font-mono"
                    onClick={(e) => (e.target as HTMLInputElement).select()}
                  />
                  <Button
                    onPress={copyToClipboard}
                    variant={copied ? 'solid' : 'ghost'}
                    color={copied ? 'success' : 'primary'}
                    size="sm"
                  >
                    {copied ? 'Copied!' : 'Copy'}
                  </Button>
                </div>
                {expiresLabel && (
                  <p className="text-xs text-gray-400 mt-3">
                    Expires {expiresLabel}. After that, remint here.
                  </p>
                )}
                {!expiresLabel && generatedUrl.includes('objectstorage') && (
                  <p className="text-xs text-gray-400 mt-3">
                    Object Storage fan-out. Lifetime follows bucket lifecycle (~1 day).
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-col gap-4">
              {/* 1. Destination */}
              {vrchatMint ? (
                <RadioGroup
                  label="Where is this going?"
                  description="VRChat paste link, or a browser sync room."
                  value={shareMode ?? ''}
                  onValueChange={(v) => {
                    if (v === 'vrchat' || v === 'watchTogether') {
                      setShareMode(v);
                      setGeneratedUrl('');
                      setWatchTogether(null);
                      setError(null);
                      setFanoutProgress(null);
                    }
                  }}
                  size="sm"
                  orientation="vertical"
                >
                  <Radio value="vrchat">VRChat cinema (paste link)</Radio>
                  <Radio value="watchTogether">{playLabel} (browser sync)</Radio>
                </RadioGroup>
              ) : (
                <p className="text-sm text-gray-300">
                  Start a <span className="font-medium text-white">{playLabel}</span> browser
                  sync room for this title.
                </p>
              )}

              {shareMode && (
                <>
                  {/* 2. Common: version */}
                  {mediaSources.length > 1 && (
                    <Select
                      label="Version / file"
                      aria-label="Media version"
                      selectedKeys={
                        selectedSourceKey ? new Set([selectedSourceKey]) : new Set()
                      }
                      onSelectionChange={(keys) => {
                        const key = Array.from(keys as Set<string>)[0];
                        if (key) setSelectedSourceKey(key);
                      }}
                      size="sm"
                      description="Multiple files for this title (e.g. Remux vs commentary)."
                    >
                      {mediaSources.map((s, i) => {
                        const key = sourceKey(s, i);
                        const size = formatSize(s.sizeBytes);
                        const text = size ? `${s.label} (${size})` : s.label;
                        return (
                          <SelectItem key={key} textValue={text}>
                            {text}
                          </SelectItem>
                        );
                      })}
                    </Select>
                  )}

                  {/* 2. Common: subtitles (select, do not mint yet) */}
                  <Select
                    label="Subtitles"
                    aria-label="Subtitle track"
                    selectedKeys={
                      subtitleSelectValue ? new Set([subtitleSelectValue]) : new Set()
                    }
                    onSelectionChange={(keys) => {
                      const key = Array.from(keys as Set<string>)[0];
                      if (!key) return;
                      setSubtitleChosen(true);
                      setSelectedSubtitleIndex(key === 'none' ? null : Number(key));
                    }}
                    size="sm"
                    description={
                      shareMode === 'watchTogether'
                        ? `Burned into the ${playLabel} bake when the pipeline supports it.`
                        : 'Burned into the stream for the headset.'
                    }
                  >
                    <SelectItem key="none" textValue="No subtitles">
                      No subtitles
                    </SelectItem>
                    {subtitles.map((s) => (
                      <SelectItem
                        key={String(s.index)}
                        textValue={`${languageLabel(s.language)} (track ${s.index})`}
                      >
                        {languageLabel(s.language)} (track {s.index})
                      </SelectItem>
                    ))}
                  </Select>

                  {/* 2. Common: TTL — both paths */}
                  {(shareMode === 'watchTogether' ||
                    (shareMode === 'vrchat' && !useFanout)) && (
                    <Select
                      label="Link lifetime"
                      aria-label="Link lifetime"
                      selectedKeys={new Set([String(ttlHours)])}
                      onSelectionChange={(keys) => {
                        const key = Array.from(keys as Set<string>)[0];
                        const n = Number(key);
                        if (Number.isFinite(n) && n > 0) setTtlHours(n);
                      }}
                      size="sm"
                      className="max-w-xs"
                      description={
                        extendedGated
                          ? 'Longer than default may require an admin Discord role.'
                          : 'After this, remint from here.'
                      }
                    >
                      {durations.map((d) => (
                        <SelectItem key={String(d.hours)} textValue={d.label}>
                          {d.label}
                          {d.extended ? ' (extended)' : ''}
                        </SelectItem>
                      ))}
                    </Select>
                  )}

                  {/* 3a. VRChat-only: audience */}
                  {shareMode === 'vrchat' && fanoutEnabled && (
                    <div className="space-y-2 rounded-lg border border-teal-800/50 bg-teal-950/15 p-3">
                      <RadioGroup
                        label="Who's watching in VRChat?"
                        description="How many headsets will paste this link."
                        value={audience}
                        onValueChange={(v) => {
                          if (v === 'friends' || v === 'group') setAudience(v);
                        }}
                        size="sm"
                        orientation="vertical"
                      >
                        <Radio value="friends">Just you and a friend (1–2)</Radio>
                        <Radio value="group">A group (3+)</Radio>
                      </RadioGroup>
                      <details className="text-xs text-gray-400">
                        <summary className="cursor-pointer text-gray-300 hover:text-white">
                          Why does this matter?
                        </summary>
                        <div className="mt-2 space-y-2">
                          <p>
                            One or two can use the live proxy. Three or more would
                            hammer it - we bake once to Object Storage instead.
                          </p>
                          <AudienceFlowDiagram />
                        </div>
                      </details>
                      {useFanout && (
                        <p className="text-xs text-amber-400/90">
                          Group link copies only when the full seekable bake finishes.
                          In VRChat use Stream mode.
                          {fanoutMaxSeconds > 0
                            ? ` Dev cap: first ${fanoutMaxSeconds}s.`
                            : ''}
                        </p>
                      )}
                    </div>
                  )}

                  {/* 3b. Watch Together path */}
                  {shareMode === 'watchTogether' && (
                    <div className="space-y-2 rounded-lg border border-violet-800/60 bg-violet-950/20 p-3">
                      <p className="text-sm text-violet-100">
                        Browser sync room. Guests need no Access or Jellyfin login.
                        Always seekable HLS. Host opens first; guest link unlocks when
                        playable (they can watch while encode finishes).
                      </p>
                      {!watchTogether ? (
                        <Button
                          color="secondary"
                          isLoading={watchLoading}
                          isDisabled={!subtitleChosen}
                          onPress={() => void startWatchTogether()}
                        >
                          Start {playLabel}
                        </Button>
                      ) : (
                        <div className="space-y-2 text-xs">
                          <label className="block text-amber-200/90">
                            Host URL (keep private)
                            <input
                              className="mt-1 w-full rounded bg-gray-900 border border-amber-700/50 px-2 py-1 font-mono"
                              readOnly
                              value={watchTogether.hostUrl}
                              onClick={(e) =>
                                (e.target as HTMLInputElement).select()
                              }
                            />
                          </label>
                          <Button
                            size="sm"
                            variant="flat"
                            onPress={() =>
                              window.open(watchTogether.hostUrl, '_blank')
                            }
                          >
                            Open host player
                          </Button>
                          {watchTogether.joinReady && watchTogether.joinUrl ? (
                            <label className="block text-emerald-200/90">
                              Guest join URL
                              <input
                                className="mt-1 w-full rounded bg-gray-900 border border-emerald-700/50 px-2 py-1 font-mono"
                                readOnly
                                value={watchTogether.joinUrl}
                                onClick={(e) =>
                                  (e.target as HTMLInputElement).select()
                                }
                              />
                            </label>
                          ) : (
                            <p className="text-violet-200/90">
                              Baking
                              {watchTogether.prepareLabel
                                ? ` — ${watchTogether.prepareLabel}`
                                : '…'}{' '}
                              Guest link unlocks when playable.
                            </p>
                          )}
                          {copied && watchTogether.joinReady && (
                            <p className="text-green-400">Guest link copied</p>
                          )}
                        </div>
                      )}
                      {!subtitleChosen && (
                        <p className="text-xs text-gray-500">
                          Pick a subtitle option above (No subtitles is fine).
                        </p>
                      )}
                    </div>
                  )}

                  {/* 4. VRChat primary action */}
                  {shareMode === 'vrchat' && !generatedUrl && (
                    <div className="space-y-2">
                      <Button
                        color="primary"
                        isLoading={loading}
                        isDisabled={!subtitleChosen}
                        onPress={() => void mintVrchatLink()}
                      >
                        {useFanout ? 'Bake VRChat group link' : 'Mint VRChat link'}
                      </Button>
                      {!subtitleChosen && (
                        <p className="text-xs text-gray-500">
                          Pick a subtitle option above (No subtitles is fine).
                        </p>
                      )}
                      {fanoutProgress && (
                        <p className="text-xs text-blue-300" role="status">
                          {fanoutProgress}
                        </p>
                      )}
                    </div>
                  )}
                </>
              )}

              {error && (
                <div className="shrink-0 p-3 bg-red-900/20 border border-red-600 rounded-lg">
                  <p className="text-red-400 text-sm">{error}</p>
                </div>
              )}
            </div>
          )}
        </ModalBody>

        <ModalFooter>
          {vrchatMint && shareMode && (
            <Button
              variant="light"
              onPress={() => {
                setShareMode(null);
                setGeneratedUrl('');
                setWatchTogether(null);
                setError(null);
                setFanoutProgress(null);
              }}
            >
              Back
            </Button>
          )}
          <Button variant="ghost" onPress={onClose}>
            {generatedUrl || watchTogether ? 'Close' : 'Cancel'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

export default SubtitleModal;
