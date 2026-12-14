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
  ingestOutcomes?: boolean;
}) {
  const report = runHistoricalStrategyTournament(input);
  if (input.ingestOutcomes === false) {
    return { report, ingestion: { recorded: 0, duplicates: 0, rejected: 0, persisted: 0, runtimeOnly: 0, skipped: true as const, reason: 'OUTCOME_INGESTION_DISABLED_FOR_INCOMPLETE_COST_MODEL' } };
  }
  const outcomes = toStrategyOutcomeRecords(report);
  const ingestion = await recordStrategyTournamentOutcomes(outcomes, report.source.sourceId);
  return { report, ingestion: { ...ingestion, skipped: false as const } };
}
