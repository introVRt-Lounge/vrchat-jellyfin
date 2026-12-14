import React, { useEffect, useState } from 'react';
import { Button, Card, CardBody } from '@heroui/react';

interface YoutubeHit {
  videoId: string;
  title: string;
  channel: string | null;
  durationSec: number | null;
  watchUrl: string;
}

function YoutubeListenPanel({ seedQuery }: { seedQuery: string }) {
  const [hits, setHits] = useState<YoutubeHit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [acquireEnabled, setAcquireEnabled] = useState(false);
  const [acquireMsg, setAcquireMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetch('/api/youtube/status')
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled) setAcquireEnabled(Boolean(data.acquireEnabled));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const q = seedQuery.trim();
    if (q.length < 2) {
      setHits([]);
      setError(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void fetch(`/api/youtube/search?q=${encodeURIComponent(q)}`)
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || 'YouTube search failed');
          if (!cancelled) {
            setHits(Array.isArray(data.results) ? data.results : []);
            setError(null);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setHits([]);
            setError(err instanceof Error ? err.message : 'YouTube search failed');
          }
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [seedQuery]);

  const copyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(url);
    } catch {
      setCopied(null);
    }
  };

  const acquire = async (url: string) => {
    setAcquireMsg(null);
    try {
      const res = await fetch('/api/youtube/acquire', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ watchUrl: url }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Acquire failed');
      setAcquireMsg(data.message || 'Queued.');
    } catch (err) {
      setAcquireMsg(err instanceof Error ? err.message : 'Acquire failed');
    }
  };

  if (!seedQuery.trim()) return null;

  return (
    <div className="mt-10 pt-8 border-t border-gray-800 max-w-xl mx-auto text-left space-y-3">
      <p className="text-sm text-gray-400">
        YouTube hits. Copy the watch URL for AVPro worlds. Unity players still need a baked MP4.
      </p>
      {error && (
        <p className="text-sm text-red-400" role="alert">
          {error}
        </p>
      )}
      {hits.map((hit) => (
        <Card key={hit.videoId} className="bg-gray-800">
          <CardBody className="p-3 space-y-2">
            <p className="font-medium">{hit.title}</p>
            <p className="text-xs text-gray-400">{hit.channel || 'YouTube'}</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="bordered" onPress={() => void copyUrl(hit.watchUrl)}>
                {copied === hit.watchUrl ? 'Copied watch URL' : 'Copy watch URL'}
              </Button>
              {acquireEnabled && (
                <Button size="sm" color="primary" onPress={() => void acquire(hit.watchUrl)}>
                  Add to library
                </Button>
              )}
            </div>
          </CardBody>
        </Card>
      ))}
      {acquireMsg && <p className="text-sm text-emerald-300">{acquireMsg}</p>}
    </div>
  );
}

export default YoutubeListenPanel;
