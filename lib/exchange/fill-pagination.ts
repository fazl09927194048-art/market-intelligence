export type BinanceFillPageResult = {
  rows: unknown[];
  complete: boolean;
  pagesFetched: number;
  blockers: string[];
};

/**
 * Fetches all pages for one Binance order using the monotonically increasing
 * trade id as fromId. It fails closed on malformed pages, repeated cursors,
 * duplicate trade IDs, or the configured page cap.
 */
export async function fetchAllBinanceOrderFills(
  fetchPage: (fromId: number | undefined, limit: number) => Promise<unknown>,
  options: { pageLimit?: number; maxPages?: number } = {},
): Promise<BinanceFillPageResult> {
  const pageLimit = options.pageLimit ?? 1000;
  const maxPages = options.maxPages ?? 20;
  const blockers: string[] = [];
  if (!Number.isSafeInteger(pageLimit) || pageLimit < 1 || pageLimit > 1000 ||
      !Number.isSafeInteger(maxPages) || maxPages < 1) {
    return { rows: [], complete: false, pagesFetched: 0, blockers: ['Invalid fill pagination limits.'] };
  }

  const rows: unknown[] = [];
  const seen = new Set<string>();
  let fromId: number | undefined;
  let pagesFetched = 0;
  let lastSeenId: number | undefined;

  while (pagesFetched < maxPages) {
    let raw: unknown;
    try {
      raw = await fetchPage(fromId, pageLimit);
    } catch {
      blockers.push('A Binance execution-fill page could not be retrieved.');
      return { rows, complete: false, pagesFetched, blockers };
    }
    if (!Array.isArray(raw)) {
      blockers.push('Binance returned a non-array execution-fill page.');
      return { rows, complete: false, pagesFetched, blockers };
    }
    pagesFetched++;
    if (raw.length > pageLimit) {
      blockers.push('Binance returned more fills than the requested page limit.');
      return { rows, complete: false, pagesFetched, blockers };
    }

    let lastId: number | undefined;
    for (const [index, item] of raw.entries()) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        blockers.push(`Fill page ${pagesFetched} row ${index} is malformed.`);
        continue;
      }
      const row = item as Record<string, unknown>;
      const rawId = row.id ?? row.tradeId;
      const id = Number(rawId);
      if (rawId === undefined || !Number.isSafeInteger(id) || id < 0) {
        blockers.push(`Fill page ${pagesFetched} contains an invalid trade id.`);
        continue;
      }
      const key = String(id);
      if (lastSeenId !== undefined && id <= lastSeenId) {
        blockers.push(`Trade id ${key} is not strictly increasing across fill pages.`);
        continue;
      }
      if (seen.has(key)) {
        blockers.push(`Trade id ${key} was repeated across fill pages.`);
        continue;
      }
      seen.add(key);
      rows.push(item);
      lastId = id;
      lastSeenId = id;
    }

    if (raw.length < pageLimit) {
      return { rows, complete: blockers.length === 0, pagesFetched, blockers };
    }
    if (lastId === undefined || lastId >= Number.MAX_SAFE_INTEGER) {
      blockers.push('A full fill page did not provide a safe advancing trade-id cursor.');
      return { rows, complete: false, pagesFetched, blockers };
    }
    const nextFromId = lastId + 1;
    if (fromId !== undefined && nextFromId <= fromId) {
      blockers.push('Binance fill pagination cursor did not advance.');
      return { rows, complete: false, pagesFetched, blockers };
    }
    fromId = nextFromId;
  }

  blockers.push('Maximum fill pagination page count reached; older fills may remain.');
  return { rows, complete: false, pagesFetched, blockers };
}
