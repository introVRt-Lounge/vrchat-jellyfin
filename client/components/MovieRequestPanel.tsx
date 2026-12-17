import React, { useEffect, useState } from 'react';
import { Button, Card, CardBody, Checkbox, Input } from '@heroui/react';
import {
  MOVIE_READY_WATCH_STORAGE_KEY,
  parseMovieReadyWatch,
  serializeMovieReadyWatch,
  upsertMovieReadyWatch,
} from '../../src/request/movieReadyNotify';

interface LookupHit {
  tmdbId: number;
  title: string;
  year: number | null;
  posterUrl: string | null;
  alreadyAvailable: boolean;
}

interface MovieRequestPanelProps {
  /** Prefill from library search; user can edit before lookup. */
  seedQuery?: string;
  /** Emphasize when library search returned nothing useful. */
  emphasize?: boolean;
}

type Phase = 'idle' | 'looking' | 'pick' | 'confirmToast' | 'submitting' | 'done' | 'error';

function rememberToastWatch(opts: {
  requestId: string;
  title: string;
  year: number | null;
}) {
  try {
    const prev = parseMovieReadyWatch(
      window.localStorage.getItem(MOVIE_READY_WATCH_STORAGE_KEY),
    );
    const next = upsertMovieReadyWatch(prev, opts);
    window.localStorage.setItem(MOVIE_READY_WATCH_STORAGE_KEY, serializeMovieReadyWatch(next));
  } catch {
    /* private mode / quota */
  }
}

function MovieRequestPanel({ seedQuery = '', emphasize = false }: MovieRequestPanelProps) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [titleQuery, setTitleQuery] = useState(seedQuery);
  const [hits, setHits] = useState<LookupHit[]>([]);
  const [pendingHit, setPendingHit] = useState<LookupHit | null>(null);
  const [toastConfirmed, setToastConfirmed] = useState(false);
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
      setError('Type at least two characters of a movie title.');
      setPhase('error');
      return;
    }
    setPhase('looking');
    setError(null);
    setMessage(null);
    setHits([]);
    setPendingHit(null);
    setToastConfirmed(false);
    try {
      const res = await fetch(`/api/movie-requests/lookup?q=${encodeURIComponent(q)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Lookup failed');
      }
      const results = Array.isArray(data.results) ? (data.results as LookupHit[]) : [];
      if (results.length === 0) {
        setError('No matching titles found to request.');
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

  const askToastConfirm = (hit: LookupHit) => {
    setPendingHit(hit);
    setToastConfirmed(false);
    setPhase('confirmToast');
  };

  const submit = async () => {
    if (!pendingHit || !toastConfirmed) return;
    setPhase('submitting');
    setError(null);
    try {
      const res = await fetch('/api/movie-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tmdbId: pendingHit.tmdbId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Request failed');
      }
      if (typeof data.requestId === 'string' && data.requestId) {
        rememberToastWatch({
          requestId: data.requestId,
          title: pendingHit.title,
          year: pendingHit.year,
        });
      }
      setMessage(
        data.message ||
          "Got it - we'll toast on this page when it's ready, and ping Discord too.",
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
    setPendingHit(null);
    setToastConfirmed(false);
    setTitleQuery(seedQuery);
  };

  return (
    <div className="max-w-xl text-left">
      {phase === 'idle' && (
        <div className="space-y-3">
          <p className="text-sm text-gray-500">
            {emphasize
              ? 'Still missing? You can request it.'
              : 'Not what you needed? You can request a different title.'}
          </p>
          <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-end">
            <Input
              type="text"
              aria-label="Movie title to request"
              placeholder="Movie title to request"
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
        <p className="text-center text-gray-400">Looking up titles…</p>
      )}

      {phase === 'pick' && (
        <div className="space-y-3">
          <p className="text-sm text-gray-300">
            Is this the one? Pick a title - we will queue it without extra details.
          </p>
          <div className="grid gap-3">
            {hits.map((hit) => (
              <Card key={hit.tmdbId} className="bg-gray-800">
                <CardBody className="flex flex-row gap-3 items-center p-3">
                  <div className="w-14 h-20 bg-gray-700 rounded overflow-hidden shrink-0">
                    {hit.posterUrl ? (
                      <img
                        src={hit.posterUrl}
                        alt=""
                        className="w-full h-full object-cover"
                        loading="lazy"
                      />
                    ) : null}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-medium truncate">
                      {hit.title}
                      {hit.year ? ` (${hit.year})` : ''}
                    </p>
                    {hit.alreadyAvailable && (
                      <p className="text-xs text-amber-300 mt-1">May already be available</p>
                    )}
                  </div>
                  <Button color="primary" size="sm" onPress={() => askToastConfirm(hit)}>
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

      {phase === 'confirmToast' && pendingHit && (
        <div className="space-y-4 rounded-lg border border-gray-700 bg-gray-900/80 p-4">
          <div>
            <p className="font-medium text-gray-100">
              {pendingHit.title}
              {pendingHit.year ? ` (${pendingHit.year})` : ''}
            </p>
          </div>
          <p className="text-sm text-gray-300">
            How you will be notified: a toast on this page when it&apos;s ready. Discord will also
            get a ping (movies keep channel announcements). Leave this tab open, or come back later
            - we will toast once it lands.
          </p>
          <Checkbox
            isSelected={toastConfirmed}
            onValueChange={setToastConfirmed}
            size="sm"
            classNames={{ label: 'text-sm text-gray-200' }}
          >
            I understand - toast on this page when it&apos;s ready
          </Checkbox>
          <div className="flex flex-wrap gap-2">
            <Button
              color="primary"
              size="sm"
              isDisabled={!toastConfirmed}
              onPress={() => void submit()}
            >
              Confirm and queue
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onPress={() => {
                setPendingHit(null);
                setToastConfirmed(false);
                setPhase('pick');
              }}
            >
              Back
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

export default MovieRequestPanel;
