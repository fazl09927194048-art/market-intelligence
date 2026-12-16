import type { Metadata } from 'next';
import StrategyLabClient from './StrategyLabClient';

export const metadata: Metadata = {
  title: 'DRO Strategy Lab',
  description: 'Historical Futures data ingestion and walk-forward strategy tournament.',
  robots: { index: false, follow: false },
};

export default function StrategyLabPage() {
  return <StrategyLabClient />;
}
