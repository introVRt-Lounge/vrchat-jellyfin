/** Jellyfin Items paging. A full page means another request may still be needed. */

export const ITEM_PAGE_SIZE = 500;

export function nextItemPageStart(
    startIndex: number,
    returned: number,
    pageSize: number,
    totalCount?: number | null,
): number | null {
    if (returned <= 0) return null;
    const next = startIndex + returned;
    if (typeof totalCount === "number" && Number.isFinite(totalCount) && next >= totalCount) {
        return null;
    }
    if (returned < pageSize) return null;
    return next;
}
