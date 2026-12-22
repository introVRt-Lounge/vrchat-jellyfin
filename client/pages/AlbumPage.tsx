import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Button, Card, CardBody } from '@heroui/react';
import AlbumMintModal from '../components/AlbumMintModal';
import MixCartPanel from '../components/MixCartPanel';
import { useMixCart } from '../MixCartContext';
import { formatRuntime } from '../formatRuntime';
import { fetchJsonWithRetry } from '../../src/httpRetry';

type AlbumDetails = {
  album: {
    itemId: string;
    name: string | null;
    artist: string | null;
    year: number | null;
    runtimeTicks: number | null;
    thumbnailUrl: string | null;
  };
  tracks: Array<{
    itemId: string;
    name: string | null;
    index: number | null;
    disc: number | null;
    runtimeTicks: number | null;
  }>;
  runtimeTicks: number;
};

function AlbumPage() {
  const { albumId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const cart = useMixCart();

  /**
   * Step back one place, not out of the app. On a pasted or bookmarked album
   * link there is no history to step into, so fall back to the Listen root.
   */
  const goBack = () => {
    if (location.key === 'default') navigate('/listen');
    else navigate(-1);
  };
  const [details, setDetails] = useState<AlbumDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mintOpen, setMintOpen] = useState(false);
  const [mixOpen, setMixOpen] = useState(false);
  const [trackMint, setTrackMint] = useState<{ itemId: string; name: string } | null>(null);

  useEffect(() => {
    if (!albumId) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchJsonWithRetry<AlbumDetails>(`/albums/${albumId}`);
        if (!cancelled) setDetails(data);
      } catch (err) {
        console.error('Album page failed:', err);
        if (!cancelled) {
          const message = err instanceof Error ? err.message : 'Failed to load album';
          setError(message === 'HTTP 404' ? 'Album not found' : message);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [albumId]);

  if (loading) {
    return (
      <div className="p-4 sm:p-8 max-w-3xl mx-auto">
        <p className="text-gray-400">Loading album…</p>
      </div>
    );
  }

  if (error || !details) {
    return (
      <div className="p-4 sm:p-8 max-w-3xl mx-auto">
        <Button variant="ghost" className="mb-4" onPress={() => navigate('/listen')}>
          ← Listen
        </Button>
        <p className="text-red-400" role="alert">
          {error || 'Album not found'}
        </p>
      </div>
    );
  }

  const { album, tracks } = details;
  const discs = new Set(tracks.map((t) => t.disc || 1));

  return (
    <div className="p-4 sm:p-8 max-w-3xl mx-auto">
      <Button variant="ghost" className="mb-4" onPress={goBack}>
        ← Back
      </Button>
      <div className="flex flex-col sm:flex-row gap-6 mb-8">
        <div className="w-40 h-40 shrink-0 rounded-lg overflow-hidden bg-gray-800">
          {album.thumbnailUrl ? (
            <img src={album.thumbnailUrl} alt="" className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-gray-500 text-sm">
              No artwork
            </div>
          )}
        </div>
        <div>
          <p className="lounge-eyebrow mb-2">Listen</p>
          <h1 className="text-2xl sm:text-3xl font-bold mb-2">{album.name || 'Untitled album'}</h1>
          <p className="text-gray-300 mb-4">
            {[album.artist, album.year, formatRuntime(details.runtimeTicks), `${tracks.length} tracks`]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <div className="flex flex-wrap gap-3">
            <Button color="primary" onPress={() => setMintOpen(true)}>
              Make one stream
            </Button>
            <Button variant="bordered" onPress={() => setMixOpen(true)}>
              Instant Mix radio
            </Button>
            <Button
              variant="bordered"
              onPress={() =>
                cart.addMany(
                  tracks.map((track) => ({
                    itemId: track.itemId,
                    name: track.name,
                    artist: album.artist,
                    albumId: album.itemId,
                    runtimeTicks: track.runtimeTicks,
                  })),
                )
              }
            >
              Add album to mix cart
            </Button>
          </div>
        </div>
      </div>

      <Card className="bg-gray-800">
        <CardBody>
          <ol className="divide-y divide-gray-700">
            {tracks.map((track, i) => (
              <li key={track.itemId} className="py-2 flex justify-between gap-4 text-sm items-center">
                <span>
                  {discs.size > 1 && track.disc ? `${track.disc}.` : ''}
                  {track.index ?? i + 1}. {track.name || 'Untitled'}
                </span>
                <span className="flex items-center gap-3 shrink-0">
                  <span className="text-gray-400">{formatRuntime(track.runtimeTicks)}</span>
                  <Button
                    size="sm"
                    variant="light"
                    isDisabled={cart.has(track.itemId) || cart.isFull}
                    onPress={() =>
                      cart.add({
                        itemId: track.itemId,
                        name: track.name,
                        artist: album.artist,
                        albumId: album.itemId,
                        runtimeTicks: track.runtimeTicks,
                      })
                    }
                  >
                    {cart.has(track.itemId) ? 'In cart' : 'Add to cart'}
                  </Button>
                  <Button
                    size="sm"
                    variant="light"
                    onPress={() =>
                      setTrackMint({ itemId: track.itemId, name: track.name || 'Untitled' })
                    }
                  >
                    Bake track
                  </Button>
                </span>
              </li>
            ))}
          </ol>
        </CardBody>
      </Card>

      <AlbumMintModal
        isOpen={mintOpen}
        onClose={() => setMintOpen(false)}
        albumId={album.itemId}
        albumName={album.name || 'Untitled album'}
        trackCount={tracks.length}
      />
      <AlbumMintModal
        isOpen={mixOpen}
        onClose={() => setMixOpen(false)}
        albumId={album.itemId}
        albumName={`${album.name || 'Untitled album'} Instant Mix`}
        trackCount={20}
        streamPath={`/albums/${album.itemId}/mix`}
        previewPath={`/albums/${album.itemId}/mix`}
        heading="Instant Mix radio"
      />
      <AlbumMintModal
        isOpen={Boolean(trackMint)}
        onClose={() => setTrackMint(null)}
        albumId={trackMint?.itemId || ''}
        albumName={trackMint?.name || 'Track'}
        trackCount={1}
        streamPath={trackMint ? `/tracks/${trackMint.itemId}/stream` : undefined}
        heading="Bake this track"
      />
      <MixCartPanel />
    </div>
  );
}

export default AlbumPage;
