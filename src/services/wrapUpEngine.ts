import crypto from 'crypto';
import { Prisma, GameStatus, OutboxStatus } from '@prisma/client';
import prisma from '../db/client';
import { withJobRun } from '../jobs/jobRunner';
import { isGameInExcludedWindow } from './scoringEngine';
import {
  calculateRankingsAndPenalties,
  RankedMemberResult,
  MemberEntry,
} from './tiebreakerRankingService';
import {
  getWeeklyDesignation,
  DesignationResolution,
} from './weeklyDesignationService';
import {
  getAcceptedSlateManifest,
  WeeklySlateManifest,
  normalizeTeamCode,
} from './authoritativeSlateService';
import type { PoolSettings } from '../types/pool';
import { evaluatePickATS } from './radarLiveConsequencesService';

const WEEK_8_HOME_SPREADS: Record<string, number> = {
  'TEN@CIN': -10.5,
  'IND@JAX': -10.5,
  'ARI@DAL': -7.5,
};

const WEEK_10_HOME_SPREADS: Record<string, number> = {
  'JAX@TEN': 10.5,
  'BUF@NYJ': 8.5,
};

// Jack's supplied Week 11 lines. The number is the home team's spread.
// Sheet (Nov 22, 2026): Colts +12.5, Saints +11.5, Bucs +7.5, Cards +15.5,
// Dolphins +16.5, Titans +8.5. Steelers vs Eagles and Ravens vs Panthers
// have no spread printed, so they score straight-up.
const WEEK_11_HOME_SPREADS: Record<string, number> = {
  'IND@HOU': -12.5,
  'NO@CHI': -11.5,
  'TB@DET': -7.5,
  'ARI@KC': -15.5,
  'MIA@BUF': -16.5,
  'TEN@DAL': -8.5,
};

// Jack's supplied Week 12 lines. The number is the home team's spread.
// Sheet (Nov 26, 2026): Eagles +8.5, Colts +6.5, Falcons +7.5, Ravens +6.5,
// Titans +14.5, Saints +10.5. Packers vs Rams, Bears vs Lions, Chiefs vs Bills,
// Broncos vs Steelers, and Jets vs Dolphins have no spread printed, so they
// score straight-up.
const WEEK_12_HOME_SPREADS: Record<string, number> = {
  'PHI@DAL': -8.5,
  'NYG@IND': -6.5,
  'ATL@MIN': -7.5,
  'BAL@HOU': -6.5,
  'TEN@JAX': -14.5,
  'NO@CIN': -10.5,
};

// Jack's supplied Week 13 lines. The number is the home team's spread.
// Sheet (Dec 6, 2026): Giants +6.5, Browns +7.5, Chargers +6.5.
// Chiefs vs Rams, Lions vs Falcons, Packers vs Saints, Jaguars vs Bears,
// and Commanders vs Titans have no spread printed, so they score straight-up.
const WEEK_13_HOME_SPREADS: Record<string, number> = {
  'SF@NYG': 6.5,
  'CIN@CLE': 7.5,
  'LAC@TB': -6.5,
};

// Jack's supplied Week 14 lines. The number is the home team's spread.
// Sheet (Dec 12, 2026): Titans +9.5 at Lions, Dolphins +15.5 vs Bears.
const WEEK_14_HOME_SPREADS: Record<string, number> = {
  'TEN@DET': -9.5,
  'CHI@MIA': 15.5,
};

// Jack's supplied Week 15 lines. The number is the home team's spread.
// Sheet (Dec 17, 2026): Chargers +10.5, Eagles +11.5, Dolphins +13.5,
// Saints +6.5. All other Week 15 league games score straight-up.
const WEEK_15_HOME_SPREADS: Record<string, number> = {
  'SF@LAC': 10.5,
  'SEA@PHI': 11.5,
  'MIA@GB': -13.5,
  'NO@TB': -6.5,
};

// Jack's supplied Week 16 lines. The number is the home team's spread.
const WEEK_16_HOME_SPREADS: Record<string, number> = {
  'HOU@PHI': 7.5,
  'CIN@IND': 7.5,
  'WAS@MIN': -7.5,
  'ARI@NO': -6.5,
};

export function getApprovedHomeSpreadForWrapUp(weekNumber: number, awayTeam: string, homeTeam: string, season: number): number | null {
  if (season !== 2026) return null;
  const spreads = weekNumber === 16 ? WEEK_16_HOME_SPREADS : weekNumber === 15 ? WEEK_15_HOME_SPREADS : weekNumber === 14 ? WEEK_14_HOME_SPREADS : weekNumber === 13 ? WEEK_13_HOME_SPREADS : weekNumber === 12 ? WEEK_12_HOME_SPREADS : weekNumber === 11 ? WEEK_11_HOME_SPREADS : weekNumber === 8 ? WEEK_8_HOME_SPREADS : weekNumber === 10 ? WEEK_10_HOME_SPREADS : null;
  if (!spreads) return null;
  return spreads[`${normalizeTeamCode(awayTeam)}@${normalizeTeamCode(homeTeam)}`] ?? null;
}

function scoreFinalWrapUpPick(pick: any, season: number, weekNumber: number): number {
  if (pick.status !== GameStatus.FINAL) return 0;
  const homeScore = Number(pick.home_score);
  const awayScore = Number(pick.away_score);
  if (pick.home_score == null || pick.away_score == null || !Number.isFinite(homeScore) || !Number.isFinite(awayScore)) return 0;
  if (!pick.home_team_id || !pick.away_team_id || !(pick.selected_team || pick.selected_team_id)) return 0;
  const homeTeam = normalizeTeamCode(String(pick.home_team_id || ''));
  const awayTeam = normalizeTeamCode(String(pick.away_team_id || ''));
  const selectedTeam = normalizeTeamCode(String(pick.selected_team || pick.selected_team_id || ''));
  if (selectedTeam !== homeTeam && selectedTeam !== awayTeam) return 0;
  const spread = getApprovedHomeSpreadForWrapUp(weekNumber, awayTeam, homeTeam, season);
  if (spread !== null) {
    return evaluatePickATS(
      { userId: String(pick.user_id), userName: '', gameId: String(pick.game_id), selectedTeam },
      { gameId: String(pick.game_id), homeTeam, awayTeam, homeScore, awayScore, spread, status: 'FINAL' }
    ).points;
  }
  const winner = homeScore > awayScore ? homeTeam : awayScore > homeScore ? awayTeam : null;
  return selectedTeam === winner ? 1 : 0;
}

export interface WrapUpOptions {
  weekNumber?: number;
  season?: number;
  seasonType?: number;
  poolId?: string;
  tiebreakerOffered?: boolean;
  previewRevision?: number | string;
  inputFingerprint?: string;
  appliedBy?: string;
  prismaClient?: typeof prisma;
  settlementEnabled?: boolean;
  penaltyPostingEnabled?: boolean;
}

export interface PoolWrapUpResult {
  applied: boolean;
  reason?:
    | 'ALREADY_WRAPPED_UP'
    | 'NO_GAMES_FOR_WEEK'
    | 'SCORE_FEED_UNAVAILABLE'
    | 'WEEK_NOT_FINAL'
    | 'DESIGNATED_GAME_UNAVAILABLE'
    | 'DESIGNATED_GAME_NOT_FINAL'
    | 'CLAIM_STORE_UNAVAILABLE'
    | 'STALE_PREVIEW_REVISION'
    | 'AUTHORITATIVE_SLATE_UNAVAILABLE'
    | 'MALFORMED_SLATE_CONFIG'
    | 'SHARED_POOL_GATE_UNAVAILABLE'
    | 'SETTLEMENT_DISABLED'
    | 'PENALTY_POSTING_DISABLED'
    | string;
  poolId: string;
  season: number;
  weekNumber: number;
  pendingCount?: number;
  earliestPendingKickoff?: Date | string | null;
  standings?: RankedMemberResult[];
  topScorers?: Array<{ userId: string; score: number; rank: number; shots: number; tiebreakerDistance?: number | null }>;
  deadPlaceMembers?: Array<{ userId: string; score: number; rank: number; shots: number; tiebreakerDistance?: number | null }>;
  penaltyAssigned?: Prisma.Decimal | number;
  processedMembers?: number;
  notificationsEnqueued?: number;
  targetGameId?: string | null;
  targetGameScore?: number | null;
  tiebreakerOffered?: boolean;
  auditSnapshot?: any;
  existingRecord?: any;
}

export interface WrapUpEngineRunResult {
  poolsScanned: number;
  poolsApplied: number;
  poolsSkipped: number;
  totalNotificationsEnqueued: number;
  results: PoolWrapUpResult[];
}

export interface WrapUpPreviewResult {
  readyToSettle: boolean;
  reasonsIfNotReady: string[];
  poolId: string;
  season: number;
  seasonType: number;
  weekNumber: number;
  acceptedRevision: number | null;
  observationTime: string | null;
  manifestFingerprint: string | null;
  expectedGames: number;
  presentGames: number;
  totalGames: number;
  completedGames: number;
  pendingGamesCount: number;
  validMappedPicks: number;
  unmappedPicks: number;
  eligibleParticipants: number;
  allGamesFinal: boolean;
  designatedGame: any | null;
  designatedGameScore: number | null;
  tiebreakerOffered: boolean;
  projectedStandings: RankedMemberResult[];
  inputFingerprint: string;
}

export interface ScopedWrapUpGamesResult {
  games: any[];
  manifest: any | null;
  customSlateEventIds: string[] | null;
  error?: 'MALFORMED_SLATE_CONFIG' | 'AUTHORITATIVE_SLATE_UNAVAILABLE' | string;
  reasonsIfNotReady?: string[];
}

/**
 * Reconciles authoritative games for weekly wrap-up (both preview and execution)
 * under one validated pool-scoped resolver (HAG58-SLATE-2026-11-03-01).
 *
 * Enforces:
 * 1. Checks accepted weekly slate manifest.
 * 2. Checks unshadowable HAG-52 historical scope (Week 8) or settings.owner_admin_v1.slates.
 * 3. Validates custom slate format: 1..32 unique alphanumeric IDs.
 * 4. Fails closed on malformed config or missing authoritative games.
 * 5. If custom slate is configured, validates every custom slate event ID is in the accepted manifest
 *    and maps to an existing game.
 * 6. Guarantees preview and execution evaluate the exact same game set.
 */
export async function resolvePoolScopedGamesForWrapUp(
  db: any,
  poolId: string,
  season: number,
  seasonType: number,
  weekNumber: number,
  settings: any
): Promise<ScopedWrapUpGamesResult> {
  const manifest = await getAcceptedSlateManifest(db, season, seasonType, weekNumber);
  const allGames = await db.game.findMany();

  // 1. Scoped Pool Slate Gate: Check unshadowable HAG-52 historical scope or configured custom slate
  let customSlateEventIds: string[] | null = null;
  if (
    poolId === '9b893bef-3b5a-4ffa-951d-8ba27f9c9782' &&
    season === 2026 &&
    seasonType === 2 &&
    weekNumber === 8
  ) {
    customSlateEventIds = [
      '401873023', '401873024', '401873025', '401873026', '401873027',
      '401873028', '401873029', '401873030', '401873031',
    ];
  } else {
    const customSlate = settings?.owner_admin_v1?.slates?.[season]?.[seasonType]?.[weekNumber];
    if (customSlate !== undefined && customSlate !== null) {
      const validIdRegex = /^[0-9a-zA-Z_-]{1,64}$/;
      const isArray = Array.isArray(customSlate.eventIds);
      // Reject non-string event IDs before any coercion (god ruling: reject, not coerce)
      const hasNonString = isArray && customSlate.eventIds.some((id: any) => typeof id !== 'string');
      if (hasNonString) {
        return {
          games: [],
          manifest,
          customSlateEventIds: null,
          error: 'MALFORMED_SLATE_CONFIG',
          reasonsIfNotReady: ['MALFORMED_SLATE_CONFIG: Custom slate eventIds must all be strings; non-string values rejected.'],
        };
      }
      const eventIds: string[] = isArray ? customSlate.eventIds.map((id: string) => id.trim()) : [];
      const allValid =
        isArray &&
        eventIds.length > 0 &&
        eventIds.length <= 32 &&
        eventIds.every((id: string) => id.length > 0 && validIdRegex.test(id)) &&
        new Set(eventIds).size === eventIds.length;

      if (!allValid) {
        return {
          games: [],
          manifest,
          customSlateEventIds: null,
          error: 'MALFORMED_SLATE_CONFIG',
          reasonsIfNotReady: ['MALFORMED_SLATE_CONFIG: Custom pool slate is malformed or invalid.'],
        };
      }
      customSlateEventIds = eventIds;
    }
  }

  // 2. Custom slate resolution
  if (customSlateEventIds !== null) {
    // If manifest exists, verify that every custom slate event ID is in accepted manifest
    if (manifest && manifest.eventIds && manifest.eventIds.length > 0) {
      const manifestSet = new Set(manifest.eventIds.map(String));
      const hasUnmanifested = customSlateEventIds.some((id) => !manifestSet.has(id));
      if (hasUnmanifested) {
        return {
          games: [],
          manifest,
          customSlateEventIds,
          error: 'MALFORMED_SLATE_CONFIG',
          reasonsIfNotReady: ['MALFORMED_SLATE_CONFIG: Custom pool slate references games outside accepted manifest.'],
        };
      }
    } else {
      return {
        games: [],
        manifest,
        customSlateEventIds,
        error: 'AUTHORITATIVE_SLATE_UNAVAILABLE',
        reasonsIfNotReady: ['AUTHORITATIVE_SLATE_UNAVAILABLE: Accepted slate manifest is required to verify custom slate.'],
      };
    }

    const customSet = new Set(customSlateEventIds);
    const filteredGames = allGames.filter((g: any) => customSet.has(String(g.externalGameId || g.id)));

    // Verify all custom slate games exist in database
    const foundIds = new Set(filteredGames.map((g: any) => String(g.externalGameId || g.id)));
    if (customSlateEventIds.some((id) => !foundIds.has(id))) {
      return {
        games: [],
        manifest,
        customSlateEventIds,
        error: 'AUTHORITATIVE_SLATE_UNAVAILABLE',
        reasonsIfNotReady: ['AUTHORITATIVE_SLATE_UNAVAILABLE: Games in custom pool slate are missing from database.'],
      };
    }

    return {
      games: filteredGames,
      manifest,
      customSlateEventIds,
    };
  }

  // 3. Verified default full manifest
  if (manifest && manifest.eventIds && manifest.eventIds.length > 0) {
    const eventSet = new Set(manifest.eventIds.map(String));
    const manifestGames = allGames.filter((g: any) => eventSet.has(String(g.externalGameId || g.id)));

    if (manifestGames.length < manifest.eventIds.length) {
      return {
        games: [],
        manifest,
        customSlateEventIds: null,
        error: 'AUTHORITATIVE_SLATE_UNAVAILABLE',
        reasonsIfNotReady: ['AUTHORITATIVE_SLATE_UNAVAILABLE: Games in accepted manifest are missing from database.'],
      };
    }

    return {
      games: manifestGames,
      manifest,
      customSlateEventIds: null,
    };
  }

  // 4. No manifest and no custom slate: fail closed — absent accepted manifest cannot
  //    establish authoritative game identity for settlement (HAG58-SLATE-2026-11-03-01).
  return {
    games: [],
    manifest: null,
    customSlateEventIds: null,
    error: 'AUTHORITATIVE_SLATE_UNAVAILABLE',
    reasonsIfNotReady: ['AUTHORITATIVE_SLATE_UNAVAILABLE: No accepted slate manifest exists for this week.'],
  };
}

/**
 * Read-only settlement preview for commissioners and admins (Decision #54).
 * Strictly zero mutations; checks slate completeness and evaluates projected rankings.
 */
export async function previewWeeklyWrapUpForPool(
  poolId: string,
  weekNumber: number,
  options: WrapUpOptions = {}
): Promise<WrapUpPreviewResult> {
  const db = options.prismaClient || prisma;

  const pool = await db.pool.findUnique({
    where: { id: poolId },
    include: {
      memberships: {
        where: { status: 'ACTIVE' },
      },
    },
  });

  if (!pool) {
    throw new Error(`Pool with ID ${poolId} not found.`);
  }

  const settings = (pool.settings as any) || {};
  const season = options.season || Number(settings.season) || 2026;
  const seasonType = options.seasonType || 2;
  const reasonsIfNotReady: string[] = [];

  // 1. Check if settlement marker table exists
  let markerTableExists = false;
  try {
    if (typeof (db as any).$queryRaw === 'function') {
      const check: any[] = (await db.$queryRaw`SELECT to_regclass('public.weekly_wrapups')::text as to_regclass;` as any[]) || [];
      markerTableExists = check[0]?.to_regclass !== null && check[0]?.to_regclass !== undefined;
    } else if (typeof (db as any).$queryRawUnsafe === 'function') {
      const check: any[] = (await db.$queryRawUnsafe(`SELECT to_regclass('public.weekly_wrapups')::text as to_regclass;`) as any[]) || [];
      markerTableExists = check[0]?.to_regclass !== null && check[0]?.to_regclass !== undefined;
    }
  } catch {
    markerTableExists = false;
  }

  if (!markerTableExists) {
    reasonsIfNotReady.push('CLAIM_STORE_UNAVAILABLE: Settlement claim store (public.weekly_wrapups) does not exist.');
  } else {
    // Check if already claimed under composite key (pool_id, season, week_number)
    const existingClaim: any[] = ((await db.$queryRawUnsafe(
      `SELECT pool_id, week_number FROM public.weekly_wrapups WHERE pool_id = $1::uuid AND (season = $2::int OR season IS NULL) AND week_number = $3::int;`,
      poolId,
      season,
      weekNumber
    ).catch(() => [])) as any[]) || [];

    if (existingClaim && existingClaim.length > 0) {
      reasonsIfNotReady.push('ALREADY_WRAPPED_UP: Week has already been officially settled.');
    }
  }

  // 2. Resolve scoped pool slate games via unified resolver (HAG58-SLATE-2026-11-03-01)
  const resolvedSlate = await resolvePoolScopedGamesForWrapUp(db, poolId, season, seasonType, weekNumber, settings);
  if (resolvedSlate.reasonsIfNotReady && resolvedSlate.reasonsIfNotReady.length > 0) {
    reasonsIfNotReady.push(...resolvedSlate.reasonsIfNotReady);
  }

  const manifest = resolvedSlate.manifest;
  const acceptedRevision = manifest?.revision ?? null;
  const observationTime = manifest?.observationTime ?? null;
  const manifestFingerprint = manifest?.manifestFingerprint ?? null;
  const expectedGames = resolvedSlate.customSlateEventIds
    ? resolvedSlate.customSlateEventIds.length
    : (manifest?.eventIds?.length ?? 0);

  const games = resolvedSlate.games;

  const excludedWindows = settings.excludedGameWindows ?? settings.excluded_game_windows;
  const nonExcludedGames = games.filter(
    (g: any) => !isGameInExcludedWindow(g.kickoffTime, excludedWindows)
  );

  if (nonExcludedGames.length === 0) {
    reasonsIfNotReady.push('NO_GAMES_FOR_WEEK: No active games found in weekly slate.');
  }

  const pendingGames = nonExcludedGames.filter(
    (g: any) => g.status !== GameStatus.FINAL || g.homeScore === null || g.awayScore === null
  );

  if (pendingGames.length > 0) {
    reasonsIfNotReady.push(`WEEK_NOT_FINAL: ${pendingGames.length} games in the weekly slate are not yet official FINAL.`);
  }

  const isWeek6Unavailable = (weekNumber === 6 && season === 2026);
  const tiebreakerOffered = !isWeek6Unavailable && (options.tiebreakerOffered !== undefined
    ? options.tiebreakerOffered
    : (settings?.tiebreaker_unavailable_weeks?.[season]?.[weekNumber] !== true));

  let designatedGameScore: number | null = null;
  let designatedGameItem: any | null = null;
  let designation: ReturnType<typeof getWeeklyDesignation> | null = null;

  if (tiebreakerOffered) {
    designation = getWeeklyDesignation(pool.settings, season, weekNumber, games as any);
    if (!designation.game) {
      reasonsIfNotReady.push(`DESIGNATED_GAME_UNAVAILABLE: Tiebreaker game status is ${designation.status}. ${designation.reason || ''}`.trim());
    } else {
      designatedGameItem = designation.game;
      if (designatedGameItem.status !== GameStatus.FINAL || designatedGameItem.homeScore === null || designatedGameItem.awayScore === null) {
        reasonsIfNotReady.push(`DESIGNATED_GAME_NOT_FINAL: Designated tiebreaker game (${designation.eventId}) has not reached official FINAL score.`);
      } else {
        designatedGameScore = Number(designatedGameItem.homeScore) + Number(designatedGameItem.awayScore);
      }
    }
  }

  // 4. Fetch member scores and map picks
  const memberScoresMap = new Map<string, number>();
  for (const m of pool.memberships) {
    memberScoresMap.set(m.userId, 0);
  }

  const picks: any[] = ((await db.$queryRawUnsafe(
    `SELECT p.user_id, p.game_id, p.selected_team, p.selected_team_id, g.home_team_id, g.away_team_id, g.home_score, g.away_score, g.status
     FROM public.picks p
     LEFT JOIN public.games g ON (g.external_game_id = p.game_id OR g.id::text = p.game_id)
     WHERE p.pool_id = $1::uuid AND (p.week = $2::int OR p.week IS NULL);`,
    poolId,
    weekNumber
  ).catch(() => [])) as any[]) || [];

  const validMappedPicks = picks.filter((p) => p.home_team_id !== null && p.home_team_id !== undefined).length;
  const unmappedPicks = picks.length - validMappedPicks;

  if (picks.length > 0 && validMappedPicks === 0) {
    reasonsIfNotReady.push(`NOT READY — AUTHORITATIVE SLATE / EVENT MAPPING UNAVAILABLE: ${picks.length} picks exist for Week ${weekNumber} but 0 join scheduled games.`);
  }

  const scopedGameIds = new Set(nonExcludedGames.flatMap((g: any) => [String(g.id), String(g.externalGameId)]).filter(Boolean));

  for (const pick of picks) {
    if (!scopedGameIds.has(String(pick.game_id))) continue;
    const points = scoreFinalWrapUpPick(pick, season, weekNumber);
    if (points > 0) memberScoresMap.set(pick.user_id, (memberScoresMap.get(pick.user_id) || 0) + points);
  }

  // 5. Fetch predictions
  const submissions = await db.weeklySubmission.findMany({
    where: { poolId, weekNumber },
  });
  const subMap = new Map(submissions.map((s: any) => [s.userId, s.tieBreakerPrediction !== null ? Number(s.tieBreakerPrediction) : null]));

  const memberEntries: MemberEntry[] = pool.memberships.map((m: any) => ({
    userId: m.userId,
    score: memberScoresMap.get(m.userId) || 0,
    tieBreakerPrediction: subMap.get(m.userId) ?? null,
  }));

  const projectedStandings = calculateRankingsAndPenalties(memberEntries, {
    actualFinalTotal: designatedGameScore,
    tiebreakerOffered,
  });

  // 6. Compute stable input fingerprint
  const inputPayload = JSON.stringify({
    poolId,
    season,
    seasonType,
    weekNumber,
    acceptedRevision,
    manifestFingerprint,
    picks: picks.map((p) => ({ u: p.user_id, g: p.game_id, t: p.selected_team || p.selected_team_id })).sort((a, b) => (a.u + a.g).localeCompare(b.u + b.g)),
    submissions: Array.from(subMap.entries()).sort((a, b) => a[0].localeCompare(b[0])),
  });
  const inputFingerprint = crypto.createHash('sha256').update(inputPayload).digest('hex');

  return {
    readyToSettle: reasonsIfNotReady.length === 0,
    reasonsIfNotReady,
    poolId,
    season,
    seasonType,
    weekNumber,
    acceptedRevision,
    observationTime,
    manifestFingerprint,
    expectedGames,
    presentGames: games.length,
    totalGames: nonExcludedGames.length,
    completedGames: nonExcludedGames.length - pendingGames.length,
    pendingGamesCount: pendingGames.length,
    validMappedPicks,
    unmappedPicks,
    eligibleParticipants: pool.memberships.length,
    allGamesFinal: pendingGames.length === 0 && nonExcludedGames.length > 0,
    designatedGame: designation?.game || null,
    designatedGameScore,
    tiebreakerOffered,
    projectedStandings,
    inputFingerprint,
  };
}

/**
 * Executes weekly settlement for a single pool with strict invariants:
 * - Decision #24: Atomic claim on weekly_wrapups table inside transaction.
 * - Decision #27: Complete-slate check; requires official FINAL status across all games.
 * - Authority P41-TIEBREAKER-CONTRACT-2026-10-17-01: Canonical competition ranking and discrete penalty schedule.
 * - Section 7 Safeguard: Current-week safeguard (fair timely entry verification).
 * - Decision #54: Pure mutations inside POST transaction; read-only preview available separately.
 * - Decision #55: Fails closed on missing feeds or unresolved designation.
 * - Decision #57: Deduplicated outbox/inbox notifications.
 */
export async function executeWeeklyWrapUpForPool(
  poolId: string,
  weekNumber: number,
  options: WrapUpOptions = {}
): Promise<PoolWrapUpResult> {
  const db = options.prismaClient || prisma;

  if (!db || typeof db.$transaction !== 'function') {
    throw new Error('CLAIM_STORE_UNAVAILABLE: Database client is unconfigured or unavailable');
  }

  return await db.$transaction(async (tx: any) => {
    const season = options.season || 2026;
    const seasonType = options.seasonType || 2;

    // Separate Activation Controls (P41 Section 6):
    // If settlement or penalty posting is disabled, refuse official settlement with zero writes.
    // Do not commit a marker and defer charges.
    const isSettlementEnabled = options.settlementEnabled !== undefined
      ? options.settlementEnabled
      : (process.env.SETTLEMENT_ENABLED !== 'false');

    const isPenaltyPostingEnabled = options.penaltyPostingEnabled !== undefined
      ? options.penaltyPostingEnabled
      : (process.env.PENALTY_POSTING_ENABLED !== 'false');

    if (!isSettlementEnabled) {
      return {
        applied: false,
        reason: 'SETTLEMENT_DISABLED',
        poolId,
        season,
        weekNumber,
      };
    }

    if (!isPenaltyPostingEnabled) {
      return {
        applied: false,
        reason: 'PENALTY_POSTING_DISABLED',
        poolId,
        season,
        weekNumber,
      };
    }

    // -------------------------------------------------------------------------
    // Step 0: Lock Order & Concurrency Gate (HAG58-SLATE-2026-11-03-01)
    // Both locks are REQUIRED. Missing capability or any error → fail closed with
    // SHARED_POOL_GATE_UNAVAILABLE; zero settlement writes may occur.
    // 0a: Weekly manifest advisory lock FIRST
    // 0b: Shared Pool Gate: FOR UPDATE; must return exactly one ACTIVE pool row
    // -------------------------------------------------------------------------
    const weeklyLockKey = `weekly_slate_${season}_${seasonType}_${weekNumber}`;
    if (typeof tx.$queryRawUnsafe !== 'function') {
      return {
        applied: false,
        reason: 'SHARED_POOL_GATE_UNAVAILABLE',
        poolId,
        season,
        weekNumber,
      };
    }

    // 0a: Advisory lock — must succeed; any error propagates (rolls back transaction).
    // PostgreSQL returns void here, which Prisma cannot deserialize via $queryRawUnsafe.
    if (typeof tx.$executeRawUnsafe === 'function') {
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1));`, weeklyLockKey);
    } else {
      await tx.$queryRawUnsafe(`SELECT 1::int AS acquired FROM pg_advisory_xact_lock(hashtext($1));`, weeklyLockKey);
    }

    // 0b: Pool row lock — must return exactly one ACTIVE row (length !== 1 denies)
    const lockedPoolRows: any[] = await tx.$queryRawUnsafe(
      `SELECT id, status FROM public.pools WHERE id = $1::uuid FOR UPDATE;`,
      poolId
    );
    if (!lockedPoolRows || lockedPoolRows.length !== 1) {
      return {
        applied: false,
        reason: 'SHARED_POOL_GATE_UNAVAILABLE',
        poolId,
        season,
        weekNumber,
      };
    }
    if (lockedPoolRows[0].status !== 'ACTIVE') {
      return {
        applied: false,
        reason: 'SHARED_POOL_GATE_UNAVAILABLE',
        poolId,
        season,
        weekNumber,
      };
    }

    // Check preview revision freshness if provided (Fail-Closed: Decision #55)
    // Authoritative read of manifest performed strictly under weekly & pool locks
    if (options.previewRevision !== undefined) {
      const manifest = await getAcceptedSlateManifest(tx, season, seasonType, weekNumber);
      if (!manifest || manifest.revision !== Number(options.previewRevision)) {
        return {
          applied: false,
          reason: 'STALE_PREVIEW_REVISION',
          poolId,
          season,
          weekNumber,
        };
      }
    }

    // -------------------------------------------------------------------------
    // Step 1: Claim Invariant (Decision #24 & #55) - Atomic Claim on weekly_wrapups
    // -------------------------------------------------------------------------
    let tableExists: any[] = [];
    try {
      if (typeof tx.$queryRaw === 'function') {
        tableExists = (await tx.$queryRaw`SELECT to_regclass('public.weekly_wrapups')::text as to_regclass;`) as any[];
      } else if (typeof tx.$queryRawUnsafe === 'function') {
        tableExists = (await tx.$queryRawUnsafe(`SELECT to_regclass('public.weekly_wrapups')::text as to_regclass;`)) as any[];
      }
    } catch {
      tableExists = [];
    }

    if (!tableExists || !tableExists[0] || !tableExists[0].to_regclass) {
      return {
        applied: false,
        reason: 'CLAIM_STORE_UNAVAILABLE',
        poolId,
        season,
        weekNumber,
      };
    }

    // Probe schema capabilities on weekly_wrapups to maintain backwards compatibility with pre-migration databases
    let hasSeasonCol = false;
    try {
      const colCheck: any[] = ((await tx.$queryRawUnsafe(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'weekly_wrapups' AND column_name = 'season';`
      ).catch(() => [])) as any[]) || [];
      hasSeasonCol = colCheck.length > 0;
    } catch {
      hasSeasonCol = false;
    }

    // Step 1: Atomic insert into weekly_wrapups
    // Claim execution marker immediately to serialize concurrent processes
    let claimResult: any[] = [];
    if (hasSeasonCol) {
      claimResult = ((await tx.$queryRawUnsafe(
        `INSERT INTO public.weekly_wrapups (pool_id, season, week_number, applied_by, input_fingerprint, accepted_revision)
         VALUES ($1::uuid, $2::int, $3::int, $4::uuid, $5::text, $6::int)
         ON CONFLICT (pool_id, season, week_number) DO NOTHING
         RETURNING pool_id, season, week_number;`,
        poolId,
        season,
        weekNumber,
        options.appliedBy || null,
        options.inputFingerprint || null,
        options.previewRevision !== undefined ? Number(options.previewRevision) : null
      )) as any[]) || [];
    } else {
      claimResult = ((await tx.$queryRawUnsafe(
        `INSERT INTO public.weekly_wrapups (pool_id, week_number)
         VALUES ($1::uuid, $2::int)
         ON CONFLICT (pool_id, week_number) DO NOTHING
         RETURNING pool_id, week_number;`,
        poolId,
        weekNumber
      )) as any[]) || [];
    }

    if (!claimResult || claimResult.length === 0) {
      let existing: any[] = [];
      if (hasSeasonCol) {
        existing = ((await tx.$queryRawUnsafe(
          `SELECT pool_id, season, week_number, applied_by, completed_at, input_fingerprint, accepted_revision, summary
           FROM public.weekly_wrapups
           WHERE pool_id = $1::uuid AND (season = $2::int OR season IS NULL) AND week_number = $3::int;`,
          poolId,
          season,
          weekNumber
        ).catch(() => [])) as any[]) || [];
      } else {
        existing = ((await tx.$queryRawUnsafe(
          `SELECT pool_id, week_number, completed_at, summary
           FROM public.weekly_wrapups
           WHERE pool_id = $1::uuid AND week_number = $2::int;`,
          poolId,
          weekNumber
        ).catch(() => [])) as any[]) || [];
      }

      const existingRecord = existing[0] || null;
      return {
        applied: false,
        reason: 'ALREADY_WRAPPED_UP',
        poolId,
        season,
        weekNumber,
        existingRecord: existingRecord ? {
          poolId: existingRecord.pool_id,
          season: existingRecord.season,
          weekNumber: existingRecord.week_number,
          appliedBy: existingRecord.applied_by,
          completedAt: existingRecord.completed_at,
          inputFingerprint: existingRecord.input_fingerprint,
          acceptedRevision: existingRecord.accepted_revision,
          summary: existingRecord.summary,
        } : null,
      };
    }

    // Helper to purge in-flight incomplete claim marker on refusal.
    // MUST NOT swallow errors: if DELETE fails, the error propagates out of the
    // transaction callback, causing Prisma to roll back — which also undoes the
    // INSERT claim. Swallowing would let the transaction commit with an orphaned claim.
    const cleanupIncompleteClaim = async () => {
      if (hasSeasonCol) {
        await tx.$queryRawUnsafe(
          `DELETE FROM public.weekly_wrapups WHERE pool_id = $1::uuid AND season = $2::int AND week_number = $3::int AND summary IS NULL;`,
          poolId, season, weekNumber
        );
      } else {
        await tx.$queryRawUnsafe(
          `DELETE FROM public.weekly_wrapups WHERE pool_id = $1::uuid AND week_number = $2::int AND summary IS NULL;`,
          poolId, weekNumber
        );
      }
    };

    // -------------------------------------------------------------------------
    // Step 2: Fetch Pool and Active Members
    // -------------------------------------------------------------------------
    const pool = await tx.pool.findUnique({
      where: { id: poolId },
      include: {
        memberships: {
          where: { status: 'ACTIVE' },
          include: {
            user: {
              select: {
                id: true,
                notificationPreference: {
                  select: { emailEnabled: true },
                },
              },
            },
          },
        },
      },
    });

    if (!pool) {
      await cleanupIncompleteClaim();
      throw new Error(`Pool with ID ${poolId} not found.`);
    }

    if (pool.memberships.length === 0) {
      await cleanupIncompleteClaim();
      throw new Error(`Pool with ID ${poolId} has no active members.`);
    }

    const settings = (pool.settings as PoolSettings) || {};
    const excludedWindows = settings.excludedGameWindows ?? settings.excluded_game_windows;

    // -------------------------------------------------------------------------
    // Step 3: Complete-Slate Check (Decision #27 & Section 8)
    // Coordinated against Unified Scoped Pool Slate Resolver (HAG58-SLATE-2026-11-03-01)
    // -------------------------------------------------------------------------
    const resolvedSlate = await resolvePoolScopedGamesForWrapUp(tx, poolId, season, seasonType, weekNumber, settings);
    if (resolvedSlate.error === 'MALFORMED_SLATE_CONFIG') {
      await cleanupIncompleteClaim();
      return {
        applied: false,
        reason: 'MALFORMED_SLATE_CONFIG',
        poolId,
        season,
        weekNumber,
      };
    }
    if (resolvedSlate.error === 'AUTHORITATIVE_SLATE_UNAVAILABLE') {
      await cleanupIncompleteClaim();
      return {
        applied: false,
        reason: 'AUTHORITATIVE_SLATE_UNAVAILABLE',
        poolId,
        season,
        weekNumber,
      };
    }

    const games = resolvedSlate.games;
    const manifest = resolvedSlate.manifest;

    const nonExcludedGames = games.filter(
      (game: any) => !isGameInExcludedWindow(game.kickoffTime, excludedWindows)
    );

    if (nonExcludedGames.length === 0) {
      await cleanupIncompleteClaim();
      throw new Error('NO_GAMES_FOR_WEEK: No games found in weekly slate.');
    }

    // Every game must have status === 'FINAL' and non-null scores
    const pendingGames = nonExcludedGames.filter(
      (g: any) => g.status !== GameStatus.FINAL || g.homeScore === null || g.awayScore === null
    );

    if (pendingGames.length > 0) {
      await cleanupIncompleteClaim();
      const sortedPending = [...pendingGames].sort(
        (a: any, b: any) => new Date(a.kickoffTime).getTime() - new Date(b.kickoffTime).getTime()
      );
      return {
        applied: false,
        reason: 'WEEK_NOT_FINAL',
        pendingCount: pendingGames.length,
        earliestPendingKickoff: sortedPending[0]?.kickoffTime ?? null,
        poolId,
        season,
        weekNumber,
      };
    }

    // -------------------------------------------------------------------------
    // Step 4: Tiebreaker Availability Check (Section 6 & 7 Safeguard)
    // -------------------------------------------------------------------------
    // If fair timely entry was not offered to all members before deadline (e.g. Week 6),
    const isWeek6Unavailable = (weekNumber === 6 && season === 2026);
    const tiebreakerOffered = !isWeek6Unavailable && (options.tiebreakerOffered !== undefined
      ? options.tiebreakerOffered
      : ((pool.settings as any)?.tiebreaker_unavailable_weeks?.[season]?.[weekNumber] !== true));

    let actualTiebreakerTotal: number | null = null;
    let designatedGameId: string | null = null;

    if (tiebreakerOffered) {
      // For weeks with tiebreaker offered: strictly require designated game and official FINAL score
      const designation = getWeeklyDesignation(pool.settings, season, weekNumber, games as any);
      if (!designation.game) {
        await cleanupIncompleteClaim();
        throw new Error(`DESIGNATED_GAME_UNAVAILABLE: Tiebreaker game unresolved (${designation.status}). ${designation.reason || ''}`);
      }

      const designatedGame = designation.game;
      if (designatedGame.status !== GameStatus.FINAL || designatedGame.homeScore === null || designatedGame.awayScore === null) {
        await cleanupIncompleteClaim();
        throw new Error('DESIGNATED_GAME_NOT_FINAL: Designated tiebreaker game has not reached official FINAL score.');
      }

      // Official combined FINAL score, including overtime
      actualTiebreakerTotal = Number(designatedGame.homeScore) + Number(designatedGame.awayScore);
      designatedGameId = designatedGame.id;
    } else {
      // When tiebreaker was not offered to members:
      // Do not require a designated tiebreaker final total that the week was explicitly not eligible to use.
      // Do not fabricate a prediction or designate a replacement game.
      actualTiebreakerTotal = null;
      designatedGameId = null;
    }

    // -------------------------------------------------------------------------
    // Step 6: Member Pick Scoring & Predictions
    // -------------------------------------------------------------------------
    const memberScoresMap = new Map<string, number>();
    for (const membership of pool.memberships) {
      memberScoresMap.set(membership.userId, 0);
    }

    // Load picks for this pool and week
    const picks: any[] = ((await tx.$queryRawUnsafe(
      `SELECT p.user_id, p.game_id, p.selected_team, p.selected_team_id, g.home_team_id, g.away_team_id, g.home_score, g.away_score, g.status
       FROM public.picks p
       LEFT JOIN public.games g ON (g.external_game_id = p.game_id OR g.id::text = p.game_id)
       WHERE p.pool_id = $1::uuid AND (p.week = $2::int OR p.week IS NULL);`,
      poolId,
      weekNumber
    ).catch(() => [])) as any[]) || [];

    const joinedCount = picks.filter((p: any) => p.home_team_id !== null && p.home_team_id !== undefined).length;
    if (picks.length > 0 && joinedCount === 0) {
      await cleanupIncompleteClaim();
      return {
        applied: false,
        reason: 'AUTHORITATIVE_SLATE_UNAVAILABLE',
        poolId,
        season,
        weekNumber,
      };
    }

    const scopedGameIds = new Set(
      nonExcludedGames.flatMap((g: any) => [String(g.id), String(g.externalGameId)]).filter(Boolean)
    );

    for (const pick of picks) {
      if (!scopedGameIds.has(String(pick.game_id))) continue;
      const points = scoreFinalWrapUpPick(pick, season, weekNumber);
      if (points > 0) memberScoresMap.set(pick.user_id, (memberScoresMap.get(pick.user_id) || 0) + points);
    }

    // Load predictions from weekly_submissions
    const weeklySubmissions = await tx.weeklySubmission.findMany({
      where: {
        poolId: pool.id,
        weekNumber,
      },
    });

    const predictionsMap = new Map<string, number | null>();
    for (const sub of weeklySubmissions) {
      if (sub.tieBreakerPrediction !== null && sub.tieBreakerPrediction !== undefined) {
        predictionsMap.set(sub.userId, Number(sub.tieBreakerPrediction));
      } else {
        predictionsMap.set(sub.userId, null);
      }
    }

    const memberEntries: MemberEntry[] = pool.memberships.map((membership: any) => ({
      userId: membership.userId,
      score: memberScoresMap.get(membership.userId) || 0,
      tieBreakerPrediction: predictionsMap.get(membership.userId) ?? null,
    }));

    // -------------------------------------------------------------------------
    // Step 7: Canonical Tiebreaker Ranking & Penalty Schedule Calculation
    // -------------------------------------------------------------------------
    const rankedStandings = calculateRankingsAndPenalties(memberEntries, {
      actualFinalTotal: actualTiebreakerTotal,
      tiebreakerOffered,
    });

    const topScorers = rankedStandings.filter((r) => r.isSafeHaven);
    const deadPlaceMembers = rankedStandings.filter((r) => r.isDeadPlace);

    // -------------------------------------------------------------------------
    // Step 8: Commit Penalties & Member Stats Atomically
    // -------------------------------------------------------------------------
    for (const member of rankedStandings) {
      // Incur weekly charge if shots > 0
      if (member.shots > 0) {
        const reason = member.isDeadPlace
          ? `DEAD_PLACE_MONARCH_S${season}_W${weekNumber}`
          : `WEEKLY_SETTLEMENT_S${season}_W${weekNumber}_RANK_${member.rank}`;

        await tx.penaltyLedger.create({
          data: {
            poolId: pool.id,
            userId: member.userId,
            weekNumber,
            delta: new Prisma.Decimal(member.shots.toString()),
            reason,
            createdById: pool.adminId,
          },
        });
      }

      // Recompute total cumulative shots drank from ledger
      const ledgerSum = await tx.penaltyLedger.aggregate({
        where: {
          poolId: pool.id,
          userId: member.userId,
        },
        _sum: {
          delta: true,
        },
      });

      const totalShotsDrank = ledgerSum._sum.delta ?? new Prisma.Decimal(0);

      await tx.poolMemberStat.upsert({
        where: {
          poolId_userId: {
            poolId: pool.id,
            userId: member.userId,
          },
        },
        update: {
          firstPlaceFinishes: member.isSafeHaven ? { increment: 1 } : undefined,
          deadPlaceFinishes: member.isDeadPlace ? { increment: 1 } : undefined,
          totalShotsDrank,
        },
        create: {
          poolId: pool.id,
          userId: member.userId,
          firstPlaceFinishes: member.isSafeHaven ? 1 : 0,
          deadPlaceFinishes: member.isDeadPlace ? 1 : 0,
          totalShotsDrank,
        },
      });
    }

    // -------------------------------------------------------------------------
    // Step 9: Outbox Enqueue Fan-Out (Decision #57)
    // -------------------------------------------------------------------------
    let notificationsEnqueued = 0;
    const now = new Date();

    for (const membership of pool.memberships) {
      const user = membership.user;
      const userId = user?.id || membership.userId;
      if (!userId) continue;

      const pref = user?.notificationPreference;

      if (pref && (pref.emailEnabled === false || (pref as any).weeklyWrapup === false)) {
        continue;
      }

      const dedupeKey = `wrapup:v1:pool:${pool.id}:week:${weekNumber}:user:${userId}`;
      const payload = {
        poolName: pool.name,
        season,
        weekNumber,
        highScorers: topScorers.map((t) => t.userId),
        deadPlaceMembers: deadPlaceMembers.map((d) => d.userId),
        deepLink: `/pools/${pool.id}/leaderboard`,
      };

      const outboxResult = await tx.outboxEvent.createMany({
        data: [
          {
            poolId: pool.id,
            recipientUserId: userId,
            type: 'WRAPUP',
            payload,
            dedupeKey,
            status: OutboxStatus.PENDING,
            attempts: 0,
            nextAttemptAt: now,
          },
        ],
        skipDuplicates: true,
      });

      await tx.inboxMessage.createMany({
        data: [
          {
            poolId: pool.id,
            userId,
            type: 'WRAPUP',
            payload,
            dedupeKey,
          },
        ],
        skipDuplicates: true,
      });

      if (outboxResult.count > 0) {
        notificationsEnqueued++;
      }
    }

    const auditSnapshot = {
      poolId: pool.id,
      season,
      seasonType,
      weekNumber,
      settledAt: new Date().toISOString(),
      appliedBy: options.appliedBy || pool.adminId,
      inputFingerprint: options.inputFingerprint || null,
      actualTiebreakerTotal,
      tiebreakerOffered,
      standings: rankedStandings.map((r) => ({
        userId: r.userId,
        score: r.score,
        rank: r.rank,
        shots: r.shots,
        isSafeHaven: r.isSafeHaven,
        isDeadPlace: r.isDeadPlace,
      })),
      topScorers: topScorers.map((t) => t.userId),
      deadPlaceMembers: deadPlaceMembers.map((d) => d.userId),
    };

    try {
      if (hasSeasonCol) {
        await tx.$queryRawUnsafe(
          `UPDATE public.weekly_wrapups
           SET summary = $1::jsonb,
               input_fingerprint = coalesce(input_fingerprint, $5),
               accepted_revision = coalesce(accepted_revision, $6)
           WHERE pool_id = $2::uuid AND (season = $3::int OR season IS NULL) AND week_number = $4::int;`,
          JSON.stringify(auditSnapshot),
          pool.id,
          season,
          weekNumber,
          options.inputFingerprint || null,
          options.previewRevision !== undefined ? Number(options.previewRevision) : null
        );
      } else {
        await tx.$queryRawUnsafe(
          `UPDATE public.weekly_wrapups
           SET summary = $1::jsonb
           WHERE pool_id = $2::uuid AND week_number = $3::int;`,
          JSON.stringify(auditSnapshot),
          pool.id,
          weekNumber
        );
      }
    } catch {
      // Non-fatal if summary column absent
    }

    return {
      applied: true,
      poolId: pool.id,
      season,
      weekNumber,
      standings: rankedStandings,
      topScorers: topScorers.map((t) => ({
        userId: t.userId,
        score: t.score,
        rank: t.rank,
        shots: t.shots,
        tiebreakerDistance: t.tiebreakerDistance,
      })),
      deadPlaceMembers: deadPlaceMembers.map((d) => ({
        userId: d.userId,
        score: d.score,
        rank: d.rank,
        shots: d.shots,
        tiebreakerDistance: d.tiebreakerDistance,
      })),
      penaltyAssigned: deadPlaceMembers.length > 0
        ? new Prisma.Decimal(deadPlaceMembers[0].shots)
        : new Prisma.Decimal(0),
      processedMembers: pool.memberships.length,
      notificationsEnqueued,
      targetGameId: designatedGameId,
      targetGameScore: actualTiebreakerTotal,
      tiebreakerOffered,
      auditSnapshot,
    };
  }, { maxWait: 15000, timeout: 30000 });
}

/**
 * Scans active pools and executes weekly wrap-up across all eligible pools.
 */
export async function runWrapUpEngine(options: WrapUpOptions = {}): Promise<{
  jobRun: any;
  engineResult: WrapUpEngineRunResult;
}> {
  const weekNumber = options.weekNumber !== undefined ? Number(options.weekNumber) : 1;
  const db = options.prismaClient || prisma;

  let engineResult: WrapUpEngineRunResult = {
    poolsScanned: 0,
    poolsApplied: 0,
    poolsSkipped: 0,
    totalNotificationsEnqueued: 0,
    results: [],
  };

  const jobRun = await withJobRun('weekly_wrapup', async () => {
    const poolWhere: Prisma.PoolWhereInput = {
      status: 'ACTIVE',
    };
    if (options.poolId) {
      poolWhere.id = options.poolId;
    }

    const pools = await db.pool.findMany({
      where: poolWhere,
      select: { id: true, name: true },
    });

    const results: PoolWrapUpResult[] = [];
    let poolsApplied = 0;
    let poolsSkipped = 0;
    let totalNotificationsEnqueued = 0;

    for (const p of pools) {
      try {
        const wrapUpRes = await executeWeeklyWrapUpForPool(p.id, weekNumber, {
          prismaClient: db,
          season: options.season,
          seasonType: options.seasonType,
          tiebreakerOffered: options.tiebreakerOffered,
          previewRevision: options.previewRevision,
          inputFingerprint: options.inputFingerprint,
          appliedBy: options.appliedBy,
        });
        results.push(wrapUpRes);
        if (wrapUpRes.applied) {
          poolsApplied++;
          totalNotificationsEnqueued += wrapUpRes.notificationsEnqueued || 0;
        } else {
          poolsSkipped++;
        }
      } catch (err: any) {
        console.error(`Error wrapping up pool ${p.id}:`, err);
        results.push({
          applied: false,
          reason: err.message || 'EXECUTION_FAILED',
          poolId: p.id,
          season: options.season || 2026,
          weekNumber,
        });
        poolsSkipped++;
      }
    }

    engineResult = {
      poolsScanned: pools.length,
      poolsApplied,
      poolsSkipped,
      totalNotificationsEnqueued,
      results,
    };

    return {
      itemsProcessed: poolsApplied,
      succeeded: poolsApplied,
      failed: 0,
      meta: {
        weekNumber,
        poolsScanned: pools.length,
        poolsApplied,
        poolsSkipped,
        totalNotificationsEnqueued,
      },
    };
  });

  return { jobRun, engineResult };
}
