import React, { useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { Input, Card, CardBody, Button } from '@heroui/react';
import { MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { filterCatalogByQuery } from '../../src/jellyfin/catalogSearch';
import { formatRuntime } from '../formatRuntime';

interface AlbumItem {
  itemId: string;
  name: string | null;
  type: string;
  artist: string | null;
  year: number | null;
  runtimeTicks: number | null;
  thumbnailUrl: string | null;
}

const PAGE_SIZE = 50;
const CATALOG_LIMIT = 100000;

function ListenLibraryPage() {
  const { libraryId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const navState = (location.state || {}) as { libraryName?: string };

  const [catalog, setCatalog] = useState<AlbumItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  useEffect(() => {
    if (!libraryId) return;
    let cancelled = false;

    const loadCatalog = async () => {
      setLoading(true);
      setError(null);
      setSearchQuery('');
      setVisibleCount(PAGE_SIZE);
      setCatalog([]);
      try {
        const params = new URLSearchParams();
        params.set('limit', String(CATALOG_LIMIT));
        params.set('offset', '0');
        const response = await fetch(`/music/${libraryId}/albums?${params}`);
        if (!response.ok) {
          throw new Error(`Failed to fetch albums: ${response.status}`);
        }
        const data: AlbumItem[] = await response.json();
        if (cancelled) return;
        setCatalog(data);
      } catch (err) {
        console.error('Error fetching albums:', err);
        if (!cancelled) {
          setError('Failed to load albums. Please try again later.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadCatalog();
    return () => {
      cancelled = true;
    };
  }, [libraryId]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [searchQuery]);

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

  const filtered = useMemo(
    () => filterCatalogByQuery(catalog, searchQuery),
    [catalog, searchQuery],
  );
  const items = filtered.slice(0, visibleCount);
  const hasMore = filtered.length > visibleCount;

  const clearSearch = () => setSearchQuery('');

  const title = navState.libraryName || 'Albums';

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

  if (error && catalog.length === 0) {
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
            {searchQuery.trim()
              ? `Showing ${items.length} of ${filtered.length} ${
                  filtered.length === 1 ? 'result' : 'results'
                } — press Esc or clear to reset`
              : `Tip: press / to focus search · ${catalog.length} albums loaded`}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-4">
        {items.map((album) => (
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
                  {[album.artist, album.year, formatRuntime(album.runtimeTicks)]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
            </CardBody>
          </Card>
        ))}
      </div>

      {items.length === 0 && (
        <div className="text-center py-12">
          <p className="text-gray-400 mb-4">
            {searchQuery ? `No albums found for "${searchQuery}"` : 'This library is empty.'}
          </p>
          {searchQuery && (
            <Button onPress={clearSearch} variant="ghost">
              Clear search
            </Button>
          )}
        </div>
      )}

      {hasMore && items.length > 0 && (
        <div className="flex justify-center mt-8">
          <Button color="primary" onPress={() => setVisibleCount((n) => n + PAGE_SIZE)}>
            Load more
          </Button>
        </div>
      )}
    </div>
  );
}

export default ListenLibraryPage;
