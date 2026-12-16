import { analyzeChartImage, buildImageTradePlan, type ImageTradePlan } from './chart-vision';
import { runIntelligenceCycle } from './intelligence-loop';
import type { ChartVisionContext } from './signal';

export type ImageEvidencePacket = {
  requestId: string;
  receivedAt: string;
  source: 'image';
  vision: ChartVisionContext & { available: boolean; error?: string };
  imageTradePlan: ImageTradePlan;
  cycle: Awaited<ReturnType<typeof runIntelligenceCycle>> | null;
  evidence: string[];
  warnings: string[];
};

function id() { return 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10); }

export async function runImageEvidencePipeline(input: { imageData: string; symbol?: string; interval?: string; liveContext?: unknown; }): Promise<ImageEvidencePacket> {
  const requestId = id();
  const receivedAt = new Date().toISOString();
  const imageData = input.imageData || '';
  const validDataUrl = /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(imageData);
  if (!validDataUrl) throw new Error('SUPPORTED_IMAGE_DATA_URL_REQUIRED');
  if (imageData.length > 14_000_000) throw new Error('IMAGE_TOO_LARGE');

  const vision = await analyzeChartImage(imageData, {
    symbol: input.symbol ?? null,
    interval: input.interval ?? null,
    ...(typeof input.liveContext === 'object' && input.liveContext ? input.liveContext : {}),
  });

  const imageTradePlan = buildImageTradePlan(vision);
  const symbol = String(input.symbol || vision.symbol || 'BTCUSDT').toUpperCase().replace(/[^A-Z0-9]/g, '') || 'BTCUSDT';
  const interval = String(input.interval || vision.timeframe || '15m');
  const warnings: string[] = [...(vision.uncertainty ?? [])];
  const evidence: string[] = [...(vision.evidence ?? [])];
  if (vision.trend) evidence.push('Visible trend: ' + vision.trend);
  if (vision.marketStructure) evidence.push('Visible market structure: ' + vision.marketStructure);
  if (vision.liquidity) evidence.push('Visible liquidity context: ' + vision.liquidity);
  if (vision.volumeContext) evidence.push('Visible volume context: ' + vision.volumeContext);
  if (vision.indicatorContext) evidence.push('Visible indicators: ' + vision.indicatorContext);

  let cycle: ImageEvidencePacket['cycle'] = null;
  // A price read from a chart screenshot is visual evidence, not an independent
  // market quote. Never inject it as a verified browser-price feed into the engine.
  if (vision.lastVisiblePrice !== null && vision.lastVisiblePrice !== undefined) {
    warnings.push('The visible chart price is image-derived and is not treated as a live market quote; DRO must cross-check it against independent market data.');
  }
  try {
    cycle = await runIntelligenceCycle(symbol, interval, null, vision);
  } catch (error) {
    warnings.push(error instanceof Error ? error.message : 'INTELLIGENCE_CYCLE_FAILED');
  }

  if (!vision.available) warnings.push('Semantic vision was unavailable; no visual fact is treated as verified.');
  if (!imageTradePlan.available) warnings.push(...imageTradePlan.warnings);
  return { requestId, receivedAt, source: 'image', vision, imageTradePlan, cycle, evidence, warnings };
}
