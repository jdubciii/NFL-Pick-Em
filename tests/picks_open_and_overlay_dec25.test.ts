import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { resolveEffectiveScoredSlateGames } from '../client/src/services/weeklyStandingsFinalityService';
import { evaluateSlateLockSummary } from '../client/src/services/lockEnforcementService';
import { CompactPicksList } from '../client/src/components/picks/CompactPicksList';
import { LiveGametrackStream } from '../client/src/components/matrix/LiveGametrackStream';
import { getJackApprovedSpreadLine } from '../client/src/services/liveScoreService';

function makeManifestGames(count: number, statusForIndex: (i: number) => 'SCHEDULED' | 'IN_PROGRESS' | 'FINAL') {
  const baseMs = Date.parse('2026-12-27T18:00:00Z');
  return Array.from({ length: count }, (_, i) => {
    const id = `evt-${i + 1}`;
    const status = statusForIndex(i);
    const kickoff = status === 'FINAL' || status === 'IN_PROGRESS'
      ? new Date(baseMs - 4 * 3600_000).toISOString()
      : new Date(baseMs + (i + 1) * 3600_000).toISOString();
    return {
      id,
      externalGameId: id,
      weekNumber: 16,
      seasonYear: 2026,
      homeTeam: 'PHI',
      awayTeam: 'HOU',
      kickoffTime: kickoff,
      canonical_kickoff_time: kickoff,
      lock_effective_at: kickoff,
      status,
      homeScore: status === 'SCHEDULED' ? undefined : 17,
      awayScore: status === 'SCHEDULED' ? undefined : 24,
    };
  });
}

describe('PICKS OPEN scored-slate scoping (Matrix & WeeklyPicks shared path)', () => {
  const poolId = '9b893bef-3b5a-4ffa-951d-8ba27f9c9782';
  const refTime = Date.parse('2026-12-25T15:30:00Z');

  it('16-game manifest, 12-game scored slate, 1 scored game final -> openCount 11, PICKS OPEN: 11', () => {
    const manifestGames = makeManifestGames(16, (i) => (i === 0 ? 'FINAL' : 'SCHEDULED'));
    const manifestEventIds = manifestGames.map((g) => g.externalGameId);
    const scoredEventIds = manifestEventIds.slice(0, 12);

    const projection = {
      status: 'VALID_CONFIG' as const,
      scope: { poolId, season: 2026, seasonType: 2, weekNumber: 16 },
      eventIds: scoredEventIds,
    };
    const scope = { poolId, season: 2026, seasonType: 2, weekNumber: 16, projection };

    const scoped = resolveEffectiveScoredSlateGames(manifestGames, manifestEventIds, scope, projection);
    expect(scoped.isVerified).toBe(true);
    expect(scoped.effectiveGames).toHaveLength(12);

    const summary = evaluateSlateLockSummary(scoped.effectiveGames, [], 0, refTime);
    expect(summary.total).toBe(12);
    expect(summary.openCount).toBe(11);
    expect(summary.lockedCount).toBe(1);
    expect(summary.lockBadgeText).toBe('PICKS OPEN: 11');
    expect(summary.isBadgeOpen).toBe(true);
  });

  it('Regression: 16-game manifest, 11-game scored slate, 3 scored games started or final -> openCount 8', () => {
    const manifestGames = makeManifestGames(16, (i) =>
      i === 0 ? 'FINAL' : i === 1 || i === 2 ? 'IN_PROGRESS' : 'SCHEDULED'
    );
    const manifestEventIds = manifestGames.map((g) => g.externalGameId);
    const scoredEventIds = manifestEventIds.slice(0, 11);

    const projection = {
      status: 'VALID_CONFIG' as const,
      scope: { poolId, season: 2026, seasonType: 2, weekNumber: 16 },
      eventIds: scoredEventIds,
    };
    const scope = { poolId, season: 2026, seasonType: 2, weekNumber: 16, projection };

    const scoped = resolveEffectiveScoredSlateGames(manifestGames, manifestEventIds, scope, projection);
    expect(scoped.isVerified).toBe(true);
    expect(scoped.effectiveGames).toHaveLength(11);

    const summary = evaluateSlateLockSummary(scoped.effectiveGames, [], 0, refTime);
    expect(summary.total).toBe(11);
    expect(summary.openCount).toBe(8);
    expect(summary.lockedCount).toBe(3);
    expect(summary.lockBadgeText).toBe('PICKS OPEN: 8');
    expect(summary.isBadgeOpen).toBe(true);
  });

  it('fails closed to UNAVAILABLE when scored slate selection is unverified', () => {
    const manifestGames = makeManifestGames(16, () => 'SCHEDULED');
    const manifestEventIds = manifestGames.map((g) => g.externalGameId);

    for (const badProjection of [
      { status: 'UNAVAILABLE' as const, scope: { poolId, season: 2026, seasonType: 2, weekNumber: 16 }, error: 'HTTP_500' },
      { status: 'LOADING' as const, scope: { poolId, season: 2026, seasonType: 2, weekNumber: 16 } },
    ]) {
      const scope = { poolId, season: 2026, seasonType: 2, weekNumber: 16, projection: badProjection };
      const scoped = resolveEffectiveScoredSlateGames(manifestGames, manifestEventIds, scope, badProjection);
      expect(scoped.isVerified).toBe(false);
      expect(scoped.effectiveGames).toHaveLength(0);

      const summary = evaluateSlateLockSummary(scoped.effectiveGames, [], 0, refTime);
      expect(summary.openCount).toBe(0);
      expect(summary.lockBadgeText).toBe('UNAVAILABLE');
      expect(summary.phaseLabel).toBe('Status unavailable');
      expect(summary.isBadgeOpen).toBe(false);
    }
  });

  it('verifies both MatrixPage and WeeklyPicks scope header counts via resolveEffectiveScoredSlateGames before evaluateSlateLockSummary', () => {
    for (const relPath of [
      'client/src/pages/MatrixPage.tsx',
      'client/src/components/WeeklyPicks.tsx',
    ]) {
      const src = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
      expect(src).toContain('resolveEffectiveScoredSlateGames(');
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
          awayScore: 24,
          homeScore: 17,
          favoriteLine: 'HOU -7.5 / PHI +7.5',
        }],
        selectedPicks: { 'g-hou-phi': 'HOU' },
        onSelectTeam: () => undefined,
      })
    );

    expect(awayWinHtml).toContain('data-testid="away-final-result"');
    expect(awayWinHtml).toContain('✔ WIN (+1)');
    expect(awayWinHtml).toContain('text-xs');
    // Result must NOT be nested inside the team label flex row before the closing div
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
