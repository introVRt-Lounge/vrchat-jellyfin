import React, { useEffect, useState } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { Input, Card, CardBody, Button, Select, SelectItem } from '@heroui/react';
import { MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { formatRuntime } from '../formatRuntime';
import { fetchUiConfig } from '../uiConfig';
import AlbumMintModal from '../components/AlbumMintModal';
import AlbumRequestPanel from '../components/AlbumRequestPanel';
import AlbumReadyToastWatcher from '../components/AlbumReadyToastWatcher';
import AlbumWantShelf from '../components/AlbumWantShelf';
import YoutubeListenPanel from '../components/YoutubeListenPanel';
import { fetchJsonWithRetry } from '../../src/httpRetry';

interface AlbumItem {
  itemId: string;
  name: string | null;
  type: string;
  artist: string | null;
  year: number | null;
  runtimeTicks: number | null;
  thumbnailUrl: string | null;
  copyCount?: number;
}

function ListenLibraryPage() {
  const { libraryId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const navState = (location.state || {}) as { libraryName?: string };

  const [albums, setAlbums] = useState<AlbumItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [albumRequestsEnabled, setAlbumRequestsEnabled] = useState(false);
  const [youtubePasteEnabled, setYoutubePasteEnabled] = useState(true);
  const [genres, setGenres] = useState<string[]>([]);
  const [genre, setGenre] = useState('');
  const [genreMixOpen, setGenreMixOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetchUiConfig().then((cfg) => {
      if (!cancelled) {
        setAlbumRequestsEnabled(Boolean(cfg.albumRequestsEnabled));
        setYoutubePasteEnabled(cfg.youtubePasteEnabled !== false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!libraryId) return;
    let cancelled = false;
    void fetchJsonWithRetry<{ genres: string[] }>(`/music/${libraryId}/genres`)
      .then((data) => {
        if (cancelled) return;
        setGenres(Array.isArray(data.genres) ? data.genres : []);
      })
      .catch((err) => {
        console.error('Error fetching music genres:', err);
        if (!cancelled) setGenres([]);
      });
    return () => {
      cancelled = true;
    };
  }, [libraryId]);

  useEffect(() => {
    if (!libraryId) return;
    let cancelled = false;
    const q = searchQuery.trim();
    const delay = q ? 250 : 0;

    const loadAlbums = async () => {
      if (q) setSearching(true);
      else setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (q) params.set('q', q);
        const data = await fetchJsonWithRetry<AlbumItem[]>(`/music/${libraryId}/albums?${params}`);
        if (cancelled) return;
        setAlbums(data);
      } catch (err) {
        console.error('Error fetching albums:', err);
        if (!cancelled) {
          setError('Failed to load albums. Please try again later.');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
          setSearching(false);
        }
      }
    };

    const timer = window.setTimeout(loadAlbums, delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [libraryId, searchQuery]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT') {
        e.preventDefault();
        const el = document.querySelector<HTMLInputElement>('input[aria-label="Search albums"]');
        el?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const clearSearch = () => setSearchQuery('');
  const title = navState.libraryName || 'Albums';
  const searchingActive = Boolean(searchQuery.trim());

  if (loading) {
    return (
      <div className="p-4 sm:p-8 max-w-7xl mx-auto">
        <h1 className="text-2xl sm:text-3xl font-bold mb-8">{title}</h1>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-4">
          {Array.from({ length: 20 }, (_, i) => (
            <Card key={i} className="bg-gray-800 animate-pulse">
              <CardBody className="p-0">
                <div className="aspect-square bg-gray-700" />
              </CardBody>
            </Card>
          ))}
        </div>
      </div>
    );
  }

  if (error && albums.length === 0) {
    return (
      <div className="p-4 sm:p-8 max-w-7xl mx-auto">
        <h1 className="text-2xl sm:text-3xl font-bold mb-8">{title}</h1>
        <div className="text-red-400 text-center" role="alert">
          <p>{error}</p>
          <Button className="mt-4" color="primary" onPress={() => window.location.reload()}>
            Retry
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto">
      <div className="mb-6 sm:mb-8">
        <Button variant="ghost" className="mb-4" onPress={() => navigate('/listen')}>
          ← Music libraries
        </Button>
        <h1 className="text-2xl sm:text-3xl font-bold mb-4">{title}</h1>
        <div className="max-w-md mb-2">
          <Input
            type="search"
            aria-label="Search albums"
            placeholder="Search albums or artists..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') clearSearch();
            }}
            startContent={<MagnifyingGlassIcon className="w-4 h-4" />}
            endContent={
              searchQuery ? (
                <Button
                  isIconOnly
                  variant="light"
                  size="sm"
                  aria-label="Clear search"
                  onPress={clearSearch}
                  className="text-gray-400 hover:text-white"
                >
                  <XMarkIcon className="w-4 h-4" />
                </Button>
              ) : null
            }
          />
          <p className="text-sm text-gray-400 mt-2">
            {searchingActive
              ? searching
                ? 'Searching…'
                : `${albums.length} ${albums.length === 1 ? 'result' : 'results'} — press Esc or clear to reset`
              : `Latest ${albums.length} additions · press / to search the rest`}
          </p>
        </div>
        {genres.length > 0 && (
          <div className="mt-4 flex flex-col sm:flex-row gap-3 sm:items-end max-w-xl">
            <Select
              label="Genre mix"
              placeholder="Pick a genre"
              selectedKeys={genre ? [genre] : []}
              onSelectionChange={(keys) => {
                const value = Array.from(keys)[0];
                setGenre(typeof value === 'string' ? value : '');
              }}
              className="flex-1"
            >
              {genres.map((name) => (
                <SelectItem key={name}>{name}</SelectItem>
              ))}
            </Select>
            <Button
              color="primary"
              isDisabled={!genre}
              onPress={() => setGenreMixOpen(true)}
            >
              Start genre mix
            </Button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-4">
        {albums.map((album) => (
          <Card
            key={album.itemId}
            isPressable
            className="bg-gray-800 hover:bg-gray-700 transition-colors group"
            onPress={() => navigate(`/album/${album.itemId}`)}
          >
            <CardBody className="p-0">
              <div className="aspect-square bg-gray-700 rounded-t-lg overflow-hidden relative">
                {album.thumbnailUrl ? (
                  <img
                    src={album.thumbnailUrl}
                    alt={album.name || 'Album'}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                    loading="lazy"
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = 'none';
                    }}
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-gray-500 text-sm">
                    No Image
                  </div>
                )}
              </div>
              <div className="p-3">
                <h3 className="font-medium text-sm line-clamp-2" title={album.name || 'Unnamed'}>
                  {album.name || 'Unnamed'}
                </h3>
                <p className="text-xs text-gray-400 mt-1 line-clamp-1">
                  {[
                    album.artist,
                    album.year,
                    formatRuntime(album.runtimeTicks),
                    album.copyCount && album.copyCount > 1 ? `${album.copyCount} copies` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
            </CardBody>
          </Card>
        ))}
      </div>

      {albums.length === 0 && (
        <div className="text-center py-12">
          <p className="text-gray-400 mb-4">
            {searchingActive ? `No albums found for "${searchQuery}"` : 'This library is empty.'}
          </p>
          {searchingActive && (
            <Button onPress={clearSearch} variant="ghost">
              Clear search
            </Button>
          )}
        </div>
      )}

      {albumRequestsEnabled && searchingActive && !searching && (
        <div className="mt-10 pt-8 border-t border-gray-800 max-w-xl mx-auto">
          <AlbumRequestPanel seedQuery={searchQuery} emphasize={albums.length === 0} />
        </div>
      )}

      {youtubePasteEnabled && searchingActive && !searching && (
        <YoutubeListenPanel seedQuery={searchQuery} />
      )}

      {albumRequestsEnabled && (
        <>
          <AlbumReadyToastWatcher />
          <AlbumWantShelf />
        </>
      )}

      {libraryId && genre && (
        <AlbumMintModal
          isOpen={genreMixOpen}
          onClose={() => setGenreMixOpen(false)}
          albumId={genre}
          albumName={`${genre} genre mix`}
          trackCount={20}
          heading="Genre mix radio"
          previewPath={`/music/${libraryId}/genres/${encodeURIComponent(genre)}/mix`}
          streamPath={`/music/${libraryId}/genres/${encodeURIComponent(genre)}/mix`}
        />
      )}
    </div>
  );
}

export default ListenLibraryPage;
