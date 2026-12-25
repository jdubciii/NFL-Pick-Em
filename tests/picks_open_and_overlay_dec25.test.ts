import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  isKickoffInPhoenixLeagueWindow,
  resolveHeaderSummarySlateGames,
} from '../client/src/services/weeklyStandingsFinalityService';
import { evaluateSlateLockSummary } from '../client/src/services/lockEnforcementService';
import { CompactPicksList } from '../client/src/components/picks/CompactPicksList';
import { LiveGametrackStream } from '../client/src/components/matrix/LiveGametrackStream';
import { getJackApprovedSpreadLine } from '../client/src/services/liveScoreService';

function makeGame(
  id: string,
  kickoffIso: string,
  status: 'SCHEDULED' | 'IN_PROGRESS' | 'FINAL' = 'SCHEDULED',
  awayTeam = 'HOU',
  homeTeam = 'PHI',
) {
  return {
    id,
    externalGameId: id,
    weekNumber: 16,
    seasonYear: 2026,
    homeTeam,
    awayTeam,
    kickoffTime: kickoffIso,
    canonical_kickoff_time: kickoffIso,
    lock_effective_at: kickoffIso,
    status,
    homeScore: status === 'SCHEDULED' ? undefined : 17,
    awayScore: status === 'SCHEDULED' ? undefined : 24,
  };
}

describe('PICKS OPEN header summary scoping (Matrix & WeeklyPicks shared path)', () => {
  const poolId = '9b893bef-3b5a-4ffa-951d-8ba27f9c9782';

  it('Production-like Week 16: VERIFIED_NO_CUSTOM_CONFIG selects 12 league-window games, 1 final -> openCount 11, PICKS OPEN: 11', () => {
    // America/Phoenix is UTC-7 year-round.
    // Thu Dec 24, 2026 18:15 Phoenix = 2026-12-25T01:15:00Z (HOU@PHI, FINAL)
    // Fri Dec 25, 2026 11:00 Phoenix = 2026-12-25T18:00:00Z (1 game)
    // Fri Dec 25, 2026 14:30 Phoenix = 2026-12-25T21:30:00Z (1 game)
    // Sat Dec 26, 2026 11:00 Phoenix = 2026-12-26T18:00:00Z (1 game)
    // Sat Dec 26, 2026 14:30 Phoenix = 2026-12-26T21:30:00Z (1 game)
    // Sat Dec 26, 2026 18:15 Phoenix = 2026-12-27T01:15:00Z (1 game)
    // Sun Dec 27, 2026 11:00 Phoenix = 2026-12-27T18:00:00Z (6 games) -> total 12
    // Sun Dec 27, 2026 14:05 Phoenix = 2026-12-27T21:05:00Z (1 game, excluded)
    // Sun Dec 27, 2026 14:25 Phoenix = 2026-12-27T21:25:00Z (1 game, excluded)
    // Sun Dec 27, 2026 18:20 Phoenix = 2026-12-28T01:20:00Z (1 game, excluded)
    // Mon Dec 28, 2026 18:15 Phoenix = 2026-12-29T01:15:00Z (1 game, excluded)
    const refTime = Date.parse('2026-12-25T15:30:00Z');
    const manifestGames = [
      makeGame('wk16-hou-phi', '2026-12-25T01:15:00Z', 'FINAL', 'HOU', 'PHI'),
      makeGame('wk16-fri-1', '2026-12-25T18:00:00Z'),
      makeGame('wk16-fri-2', '2026-12-25T21:30:00Z'),
      makeGame('wk16-sat-1', '2026-12-26T18:00:00Z'),
      makeGame('wk16-sat-2', '2026-12-26T21:30:00Z'),
      makeGame('wk16-sat-3', '2026-12-27T01:15:00Z'),
      makeGame('wk16-sun-am-1', '2026-12-27T18:00:00Z'),
      makeGame('wk16-sun-am-2', '2026-12-27T18:00:00Z'),
      makeGame('wk16-sun-am-3', '2026-12-27T18:00:00Z'),
      makeGame('wk16-sun-am-4', '2026-12-27T18:00:00Z'),
      makeGame('wk16-sun-am-5', '2026-12-27T18:00:00Z'),
      makeGame('wk16-sun-am-6', '2026-12-27T18:00:00Z'),
      makeGame('wk16-sun-pm-1', '2026-12-27T21:05:00Z'),
      makeGame('wk16-sun-pm-2', '2026-12-27T21:25:00Z'),
      makeGame('wk16-snf', '2026-12-28T01:20:00Z'),
      makeGame('wk16-mnf', '2026-12-29T01:15:00Z'),
    ];
    const manifestEventIds = manifestGames.map((g) => g.externalGameId);

    const projection = {
      status: 'VERIFIED_NO_CUSTOM_CONFIG' as const,
      scope: { poolId, season: 2026, seasonType: 2, weekNumber: 16 },
      defaultPolicy: 'FULL_MANIFEST' as const,
    };
    const scope = { poolId, season: 2026, seasonType: 2, weekNumber: 16, projection };

    const scoped = resolveHeaderSummarySlateGames(manifestGames, manifestEventIds, scope, projection);
    expect(scoped.isVerified).toBe(true);
    expect(scoped.effectiveGames).toHaveLength(12);

    const summary = evaluateSlateLockSummary(scoped.effectiveGames, [], 0, refTime);
    expect(summary.total).toBe(12);
    expect(summary.openCount).toBe(11);
    expect(summary.lockedCount).toBe(1);
    expect(summary.lockBadgeText).toBe('PICKS OPEN: 11');
    expect(summary.isBadgeOpen).toBe(true);
  });

  it('Production-like Week 15 regression: VERIFIED_NO_CUSTOM_CONFIG selects 11 league-window games, 3 started or final -> openCount 8', () => {
    const refTime = Date.parse('2026-12-19T22:00:00Z');
    const manifestGames = [
      makeGame('wk15-thu', '2026-12-18T01:15:00Z', 'FINAL'),
      makeGame('wk15-sat-1', '2026-12-19T20:00:00Z', 'IN_PROGRESS'),
      makeGame('wk15-sat-2', '2026-12-19T21:30:00Z', 'IN_PROGRESS'),
      makeGame('wk15-sun-am-1', '2026-12-20T18:00:00Z'),
      makeGame('wk15-sun-am-2', '2026-12-20T18:00:00Z'),
      makeGame('wk15-sun-am-3', '2026-12-20T18:00:00Z'),
      makeGame('wk15-sun-am-4', '2026-12-20T18:00:00Z'),
      makeGame('wk15-sun-am-5', '2026-12-20T18:00:00Z'),
      makeGame('wk15-sun-am-6', '2026-12-20T18:00:00Z'),
      makeGame('wk15-sun-am-7', '2026-12-20T18:00:00Z'),
      makeGame('wk15-sun-am-8', '2026-12-20T18:00:00Z'),
      makeGame('wk15-sun-pm-1', '2026-12-20T21:05:00Z'),
      makeGame('wk15-sun-pm-2', '2026-12-20T21:25:00Z'),
      makeGame('wk15-sun-pm-3', '2026-12-20T21:25:00Z'),
      makeGame('wk15-snf', '2026-12-21T01:20:00Z'),
      makeGame('wk15-mnf', '2026-12-22T01:15:00Z'),
    ];
    const manifestEventIds = manifestGames.map((g) => g.externalGameId);

    const projection = {
      status: 'VERIFIED_NO_CUSTOM_CONFIG' as const,
      scope: { poolId, season: 2026, seasonType: 2, weekNumber: 15 },
      defaultPolicy: 'FULL_MANIFEST' as const,
    };
    const scope = { poolId, season: 2026, seasonType: 2, weekNumber: 15, projection };

    const scoped = resolveHeaderSummarySlateGames(manifestGames, manifestEventIds, scope, projection);
    expect(scoped.isVerified).toBe(true);
    expect(scoped.effectiveGames).toHaveLength(11);

    const summary = evaluateSlateLockSummary(scoped.effectiveGames, [], 0, refTime);
    expect(summary.total).toBe(11);
    expect(summary.openCount).toBe(8);
    expect(summary.lockedCount).toBe(3);
    expect(summary.lockBadgeText).toBe('PICKS OPEN: 8');
    expect(summary.isBadgeOpen).toBe(true);
  });

  it('Custom VALID_CONFIG overrides the default league window', () => {
    const refTime = Date.parse('2026-12-25T15:30:00Z');
    const manifestGames = [
      makeGame('wk16-thu', '2026-12-25T01:15:00Z', 'FINAL'),
      makeGame('wk16-sun-am', '2026-12-27T18:00:00Z', 'SCHEDULED'),
      makeGame('wk16-mnf', '2026-12-29T01:15:00Z', 'SCHEDULED'),
    ];
    const manifestEventIds = manifestGames.map((g) => g.externalGameId);

    // Explicitly include MNF game and exclude Thu game
    const projection = {
      status: 'VALID_CONFIG' as const,
      scope: { poolId, season: 2026, seasonType: 2, weekNumber: 16 },
      eventIds: ['wk16-sun-am', 'wk16-mnf'],
    };
    const scope = { poolId, season: 2026, seasonType: 2, weekNumber: 16, projection };

    const scoped = resolveHeaderSummarySlateGames(manifestGames, manifestEventIds, scope, projection);
    expect(scoped.isVerified).toBe(true);
    expect(scoped.effectiveGames.map((g) => g.id)).toEqual(['wk16-sun-am', 'wk16-mnf']);

    const summary = evaluateSlateLockSummary(scoped.effectiveGames, [], 0, refTime);
    expect(summary.total).toBe(2);
    expect(summary.openCount).toBe(2);
    expect(summary.lockBadgeText).toBe('PICKS OPEN: 2');
  });

  it('fails closed to UNAVAILABLE when kickoff data is missing or invalid in VERIFIED_NO_CUSTOM_CONFIG', () => {
    const refTime = Date.parse('2026-12-25T15:30:00Z');
    const projection = {
      status: 'VERIFIED_NO_CUSTOM_CONFIG' as const,
      scope: { poolId, season: 2026, seasonType: 2, weekNumber: 16 },
      defaultPolicy: 'FULL_MANIFEST' as const,
    };
    const scope = { poolId, season: 2026, seasonType: 2, weekNumber: 16, projection };

    const missingKickoffGames = [
      makeGame('g1', '2026-12-27T18:00:00Z'),
      { ...makeGame('g2', ''), canonical_kickoff_time: '', kickoffTime: '' },
    ];
    const resMissing = resolveHeaderSummarySlateGames(
      missingKickoffGames,
      ['g1', 'g2'],
      scope,
      projection,
    );
    expect(resMissing.isVerified).toBe(false);
    expect(resMissing.status).toBe('UNAVAILABLE');
    expect(resMissing.effectiveGames).toHaveLength(0);
    expect(evaluateSlateLockSummary(resMissing.effectiveGames, [], 0, refTime).lockBadgeText).toBe('UNAVAILABLE');

    const invalidKickoffGames = [
      makeGame('g1', '2026-12-27T18:00:00Z'),
      makeGame('g2', 'not-a-date'),
    ];
    const resInvalid = resolveHeaderSummarySlateGames(
      invalidKickoffGames,
      ['g1', 'g2'],
      scope,
      projection,
    );
    expect(resInvalid.isVerified).toBe(false);
    expect(resInvalid.status).toBe('UNAVAILABLE');
    expect(resInvalid.effectiveGames).toHaveLength(0);
    expect(evaluateSlateLockSummary(resInvalid.effectiveGames, [], 0, refTime).lockBadgeText).toBe('UNAVAILABLE');

    // Direct helper check for Sunday 11:00 vs 11:01 Phoenix
    expect(isKickoffInPhoenixLeagueWindow('2026-12-27T18:00:00Z')).toBe(true);
    expect(isKickoffInPhoenixLeagueWindow('2026-12-27T18:01:00Z')).toBe(false);
    expect(isKickoffInPhoenixLeagueWindow('2026-12-29T01:15:00Z')).toBe(false);
    expect(isKickoffInPhoenixLeagueWindow('1970-01-01T00:00:00Z')).toBeNull();
  });

  it('fails closed to UNAVAILABLE when scored slate projection is unverified', () => {
    const manifestGames = [makeGame('g1', '2026-12-27T18:00:00Z')];
    const manifestEventIds = ['g1'];
    const refTime = Date.parse('2026-12-25T15:30:00Z');

    for (const badProjection of [
      { status: 'UNAVAILABLE' as const, scope: { poolId, season: 2026, seasonType: 2, weekNumber: 16 }, error: 'HTTP_500' },
      { status: 'LOADING' as const, scope: { poolId, season: 2026, seasonType: 2, weekNumber: 16 } },
    ]) {
      const scope = { poolId, season: 2026, seasonType: 2, weekNumber: 16, projection: badProjection };
      const scoped = resolveHeaderSummarySlateGames(manifestGames, manifestEventIds, scope, badProjection);
      expect(scoped.isVerified).toBe(false);
      expect(scoped.effectiveGames).toHaveLength(0);

      const summary = evaluateSlateLockSummary(scoped.effectiveGames, [], 0, refTime);
      expect(summary.openCount).toBe(0);
      expect(summary.lockBadgeText).toBe('UNAVAILABLE');
      expect(summary.phaseLabel).toBe('Status unavailable');
      expect(summary.isBadgeOpen).toBe(false);
    }
  });

  it('verifies both MatrixPage and WeeklyPicks use shared resolveHeaderSummarySlateGames before evaluateSlateLockSummary', () => {
    for (const relPath of [
      'client/src/pages/MatrixPage.tsx',
      'client/src/components/WeeklyPicks.tsx',
    ]) {
      const src = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
      expect(src).toContain('resolveHeaderSummarySlateGames(');
      expect(src).toContain('isScoredSlateVerified ? slateResolutionResult.effectiveGames : []');
      expect(src).toContain('fetchScopedSlateProjection(');
    }
  });
});

describe('Spread label and order consistency', () => {
  it('renders Line: (never FAV:) on LiveGametrackStream for Week 16', () => {
    const line = getJackApprovedSpreadLine(16, 'HOU', 'PHI', 2026);
    expect(line).toBe('HOU -7.5 / PHI +7.5');

    const html = renderToStaticMarkup(
      React.createElement(LiveGametrackStream, {
        weekNumber: 16,
        games: [{
          id: 'evt-hou-phi',
          name: 'Houston Texans at Philadelphia Eagles',
          shortName: 'HOU @ PHI',
          homeTeam: { code: 'PHI', name: 'Eagles', score: '17' },
          awayTeam: { code: 'HOU', name: 'Texans', score: '24' },
          status: 'FINAL',
          clock: '0:00',
          period: 4,
          favoriteLine: line,
          spread: 7.5,
          seasonYear: 2026,
        }],
      })
    );

    expect(html).toContain('Line: HOU -7.5 / PHI +7.5');
    expect(html).not.toContain('FAV:');
  });
});

describe('CompactPicksList final WIN/LOSS non-overlapping layout', () => {
  it('places away WIN (+1) and away LOSS in a separate container below the team label row', () => {
    const awayWinHtml = renderToStaticMarkup(
      React.createElement(CompactPicksList, {
        games: [{
          gameId: 'g-hou-phi',
          awayTeam: 'HOU',
          homeTeam: 'PHI',
          kickoffTime: 'Thu 6:15 PM',
          isLocked: true,
          gameStatus: 'FINAL',
          awayScore: 27,
          homeScore: 17,
          spread: '7.5',
          favoriteLine: 'HOU -7.5 / PHI +7.5',
        }],
        selectedPicks: { 'g-hou-phi': 'HOU' },
        onSelectTeam: () => undefined,
      })
    );

    expect(awayWinHtml).toContain('data-testid="away-final-result"');
    expect(awayWinHtml).toContain('✔ WIN (+1)');
    expect(awayWinHtml).toContain('text-xs');
    const awayRowMatch = awayWinHtml.match(/<div class="flex items-center justify-between w-full min-w-0 gap-1">([\s\S]*?)<\/div>\s*<div class="mt-0\.5 w-full text-left" data-testid="away-final-result">/);
    expect(awayRowMatch).not.toBeNull();
    expect(awayRowMatch?.[1]).toContain('HOU');
    expect(awayRowMatch?.[1]).not.toContain('WIN (+1)');

    const awayLossHtml = renderToStaticMarkup(
      React.createElement(CompactPicksList, {
        games: [{
          gameId: 'g-hou-phi',
          awayTeam: 'HOU',
          homeTeam: 'PHI',
          kickoffTime: 'Thu 6:15 PM',
          isLocked: true,
          gameStatus: 'FINAL',
          awayScore: 17,
          homeScore: 24,
        }],
        selectedPicks: { 'g-hou-phi': 'HOU' },
        onSelectTeam: () => undefined,
      })
    );

    expect(awayLossHtml).toContain('data-testid="away-final-result"');
    expect(awayLossHtml).toContain('✘ LOSS');
  });

  it('places home WIN (+1) and home LOSS in a separate container below the team label row', () => {
    const homeWinHtml = renderToStaticMarkup(
      React.createElement(CompactPicksList, {
        games: [{
          gameId: 'g-ari-no',
          awayTeam: 'ARI',
          homeTeam: 'NO',
          kickoffTime: 'Sun 11:00 AM',
          isLocked: true,
          gameStatus: 'FINAL',
          awayScore: 14,
          homeScore: 27,
          spread: '-6.5',
          favoriteLine: 'ARI +6.5 / NO -6.5',
        }],
        selectedPicks: { 'g-ari-no': 'NO' },
        onSelectTeam: () => undefined,
      })
    );

    expect(homeWinHtml).toContain('data-testid="home-final-result"');
    expect(homeWinHtml).toContain('✔ WIN (+1)');
    const homeRowMatch = homeWinHtml.match(/<div class="flex items-center justify-between w-full min-w-0 gap-1">([\s\S]*?)<\/div>\s*<div class="mt-0\.5 w-full text-left" data-testid="home-final-result">/);
    expect(homeRowMatch).not.toBeNull();
    expect(homeRowMatch?.[1]).toContain('NO');
    expect(homeRowMatch?.[1]).not.toContain('WIN (+1)');

    const homeLossHtml = renderToStaticMarkup(
      React.createElement(CompactPicksList, {
        games: [{
          gameId: 'g-ari-no',
          awayTeam: 'ARI',
          homeTeam: 'NO',
          kickoffTime: 'Sun 11:00 AM',
          isLocked: true,
          gameStatus: 'FINAL',
          awayScore: 27,
          homeScore: 14,
        }],
        selectedPicks: { 'g-ari-no': 'NO' },
        onSelectTeam: () => undefined,
      })
    );

    expect(homeLossHtml).toContain('data-testid="home-final-result"');
    expect(homeLossHtml).toContain('✘ LOSS');
  });
});
