import { areTeamIdentitiesEquivalent } from '../../services/dependableInfoService';
import { evaluatePickATS } from '../../services/radarLiveConsequencesService';

export type FinalPickOutcome = 'WIN' | 'LOSS' | 'PUSH' | 'TIE' | 'UNKNOWN';

export interface FinalPickOutcomeInput {
  isFinal: boolean;
  selectedTeam?: string | null;
  homeTeam: string;
  awayTeam: string;
  homeScore?: number | null;
  awayScore?: number | null;
  spread?: number | string | null;
  favoriteLine?: string | null;
}

/**
 * Resolves the final display outcome (WIN / LOSS / PUSH / TIE / UNKNOWN)
 * using the same ATS logic as league projection and settlement.
 *
 * - Uses the authoritative numeric home `spread` (never parses `favoriteLine`).
 * - If a spread game is missing its numeric spread (or it is non-finite), fails closed
 *   to `UNKNOWN` rather than guessing straight-up.
 * - Straight-up games (no spread and no favoriteLine) decide by final score.
 */
export function resolveFinalPickOutcome(input: FinalPickOutcomeInput): FinalPickOutcome {
  const {
    isFinal,
    selectedTeam,
    homeTeam,
    awayTeam,
    homeScore,
    awayScore,
    spread,
    favoriteLine,
  } = input;

  if (!isFinal || !selectedTeam) return 'UNKNOWN';
  if (
    homeScore == null ||
    awayScore == null ||
    !Number.isFinite(Number(homeScore)) ||
    !Number.isFinite(Number(awayScore))
  ) {
    return 'UNKNOWN';
  }

  const pickedHome = areTeamIdentitiesEquivalent(selectedTeam, homeTeam);
  const pickedAway = areTeamIdentitiesEquivalent(selectedTeam, awayTeam);
  if (!pickedHome && !pickedAway) return 'UNKNOWN';

  const hasRawSpread = spread !== undefined && spread !== null && String(spread).trim() !== '';
  const hasFavoriteLine = typeof favoriteLine === 'string' && favoriteLine.trim().length > 0;

  if (hasRawSpread) {
    const numericSpread = Number(spread);
    if (!Number.isFinite(numericSpread)) {
      return 'UNKNOWN';
    }
    const ats = evaluatePickATS(
      { userId: '', userName: '', gameId: '', selectedTeam: pickedHome ? homeTeam : awayTeam },
      {
        gameId: '',
        homeTeam,
        awayTeam,
        homeScore: Number(homeScore),
        awayScore: Number(awayScore),
        spread: numericSpread,
        status: 'FINAL',
      },
    );
    if (ats.points === null) return 'UNKNOWN';
    if (ats.push) return 'PUSH';
    return ats.covered ? 'WIN' : 'LOSS';
  }

  // Spread game missing its authoritative numeric spread: fail closed rather than guessing straight-up.
  if (hasFavoriteLine) {
    return 'UNKNOWN';
  }

  // Straight-up game (no spread).
  const homeNum = Number(homeScore);
  const awayNum = Number(awayScore);
  if (homeNum === awayNum) return 'TIE';
  const homeWon = homeNum > awayNum;
  return (pickedHome && homeWon) || (pickedAway && !homeWon) ? 'WIN' : 'LOSS';
}
