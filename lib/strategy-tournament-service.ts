import {
  runHistoricalStrategyTournament,
  toStrategyOutcomeRecords,
  type TournamentCandle,
  type TournamentConfig,
  type TournamentEvidence,
} from './dro-cognitive-core/historical-strategy-tournament';
import { recordStrategyTournamentOutcomes } from './analyst-memory';

/** Runs an offline tournament and writes only explicitly split, matured results to analyst memory. */
export async function executeStrategyTournament(input: {
  candles: TournamentCandle[];
  config: TournamentConfig;
  evidence?: TournamentEvidence[];
  now?: number;
}) {
  const report = runHistoricalStrategyTournament(input);
  const outcomes = toStrategyOutcomeRecords(report);
  const ingestion = await recordStrategyTournamentOutcomes(outcomes, report.source.sourceId);
  return { report, ingestion };
}
