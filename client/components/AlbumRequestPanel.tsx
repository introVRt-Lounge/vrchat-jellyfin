import React, { useEffect, useState } from 'react';
import { Button, Card, CardBody, Input } from '@heroui/react';

interface LookupHit {
  foreignAlbumId: string;
  title: string;
  artist: string | null;
  year: number | null;
  coverUrl: string | null;
  alreadyAvailable: boolean;
}

interface AlbumRequestPanelProps {
  seedQuery?: string;
  emphasize?: boolean;
}

type Phase = 'idle' | 'looking' | 'pick' | 'submitting' | 'done' | 'error';

function AlbumRequestPanel({ seedQuery = '', emphasize = false }: AlbumRequestPanelProps) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [titleQuery, setTitleQuery] = useState(seedQuery);
  const [hits, setHits] = useState<LookupHit[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (phase === 'idle') {
      setTitleQuery(seedQuery);
    }
  }, [seedQuery, phase]);

  const startLookup = async () => {
    const q = titleQuery.trim();
    if (q.length < 2) {
      setError('Type at least two characters of an album or artist.');
      setPhase('error');
      return;
    }
    setPhase('looking');
    setError(null);
    setMessage(null);
    setHits([]);
    try {
      const res = await fetch(`/api/album-requests/lookup?q=${encodeURIComponent(q)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Lookup failed');
      }
      const results = Array.isArray(data.results) ? (data.results as LookupHit[]) : [];
      if (results.length === 0) {
        setError('No matching albums found to request.');
        setPhase('error');
        return;
      }
      setHits(results);
      setPhase('pick');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lookup failed');
      setPhase('error');
    }
  };

  const submit = async (hit: LookupHit) => {
    setPhase('submitting');
    setError(null);
    try {
      const res = await fetch('/api/album-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ foreignAlbumId: hit.foreignAlbumId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Request failed');
      }
      setMessage(
        data.message ||
          "Got it - we'll try to add that. You'll get a ping when it's ready.",
      );
      setPhase('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
      setPhase('error');
    }
  };

  const reset = () => {
    setPhase('idle');
    setError(null);
    setMessage(null);
    setHits([]);
    setTitleQuery(seedQuery);
  };

  return (
    <div className="max-w-xl text-left">
      {phase === 'idle' && (
        <div className="space-y-3">
          <p className="text-sm text-gray-500">
            {emphasize
              ? 'Still missing? You can request the album.'
              : 'Not what you needed? You can request a different album.'}
          </p>
          <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-end">
            <Input
              type="text"
              aria-label="Album to request"
              placeholder="Album or artist to request"
              value={titleQuery}
              onChange={(e) => setTitleQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void startLookup();
              }}
              className="flex-1"
              size="sm"
            />
            <Button color="default" variant="bordered" size="sm" onPress={() => void startLookup()}>
              Request
            </Button>
          </div>
        </div>
      )}

      {phase === 'looking' && (
        <p className="text-center text-gray-400">Looking up albums…</p>
      )}

      {phase === 'pick' && (
        <div className="space-y-3">
          <p className="text-sm text-gray-300">
            Is this the one? Pick an album - we will queue it without extra details.
          </p>
          <div className="grid gap-3">
            {hits.map((hit) => (
              <Card key={hit.foreignAlbumId} className="bg-gray-800">
                <CardBody className="flex flex-row gap-3 items-center p-3">
                  <div className="w-14 h-14 bg-gray-700 rounded overflow-hidden shrink-0">
                    {hit.coverUrl ? (
                      <img
                        src={hit.coverUrl}
                        alt=""
                        className="w-full h-full object-cover"
                        loading="lazy"
                      />
                    ) : null}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-medium truncate">{hit.title}</p>
                    <p className="text-xs text-gray-400 truncate">
                      {[hit.artist, hit.year].filter(Boolean).join(' · ')}
                    </p>
                    {hit.alreadyAvailable && (
                      <p className="text-xs text-amber-300 mt-1">May already be available</p>
                    )}
                  </div>
                  <Button color="primary" size="sm" onPress={() => void submit(hit)}>
                    Request
                  </Button>
                </CardBody>
              </Card>
            ))}
          </div>
          <div className="text-center">
            <Button variant="ghost" onPress={reset}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {phase === 'submitting' && (
        <p className="text-center text-gray-400">Sending request…</p>
      )}

      {phase === 'done' && message && (
        <div className="space-y-3 text-center">
          <p className="text-emerald-300" role="status">
            {message}
          </p>
          <Button variant="ghost" size="sm" onPress={reset}>
            Request another
          </Button>
        </div>
      )}

      {phase === 'error' && error && (
        <div className="text-center space-y-3">
          <p className="text-red-400" role="alert">
            {error}
          </p>
          <Button variant="ghost" onPress={reset}>
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}

export default AlbumRequestPanel;
