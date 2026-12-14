/** Jellyfin RunTimeTicks are 100-nanosecond units. */
export function formatRuntime(ticks: number | null | undefined): string {
  if (typeof ticks !== 'number' || !Number.isFinite(ticks) || ticks <= 0) {
    return '';
  }
  const totalSec = Math.round(ticks / 10_000_000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
