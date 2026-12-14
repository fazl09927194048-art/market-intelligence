export type DataQualityStatus = 'HEALTHY' | 'INCOMPLETE' | 'UNAVAILABLE';

const HEALTHY = new Set(['AVAILABLE', 'COVERED', 'HEALTHY', 'CONNECTED']);
const INCOMPLETE = new Set(['INCOMPLETE', 'STALE_OR_INCOMPLETE', 'UNHEALTHY']);

export function classifyDataQualityStatus(value: unknown): DataQualityStatus {
  if (typeof value !== 'string') return 'UNAVAILABLE';
  if (HEALTHY.has(value)) return 'HEALTHY';
  if (INCOMPLETE.has(value)) return 'INCOMPLETE';
  return 'UNAVAILABLE';
}

export function areAllDataSourcesHealthy(sourceHealth: Record<string, unknown>): boolean {
  const entries = Object.values(sourceHealth);
  return entries.length > 0 && entries.every(value => classifyDataQualityStatus(value) === 'HEALTHY');
}
