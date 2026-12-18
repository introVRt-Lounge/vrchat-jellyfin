/**
 * Share modal subtitle pick.
 * null = No subtitles (the default so Start/Mint is ready without a forced click).
 */
export type ShareSubtitleIndex = number | null;

export function defaultShareSubtitleIndex(): ShareSubtitleIndex {
  return null;
}

/** HeroUI Select key for the controlled subtitle dropdown. */
export function shareSubtitleSelectKey(index: ShareSubtitleIndex): string {
  return index == null ? 'none' : String(index);
}

export function shareSubtitleIndexFromSelectKey(key: string): ShareSubtitleIndex {
  if (key === 'none') return null;
  const n = Number(key);
  return Number.isFinite(n) ? n : null;
}
