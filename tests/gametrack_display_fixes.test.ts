import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import path from 'node:path';
import {
  LiveGametrackStream,
  type LiveGameflowCardData,
} from '../client/src/components/matrix/LiveGametrackStream';
import { evaluateSlateLockSummary } from '../client/src/services/lockEnforcementService';

describe('Gametrack display bug fixes (Dec 19)', () => {
  it('Fix 1: LiveGametrackStream omits Line and situation when fallback card has null spread/yardLine and empty possession/downAndDistance', () => {
    const fallbackCard: LiveGameflowCardData = {
      gameId: '401872999',
      awayTeam: 'KC',
      homeTeam: 'BUF',
      awayScore: 14,
      homeScore: 10,
      spread: null,
      quarter: 'LIVE',
      timeRemaining: '',
      possession: '',
      downAndDistance: '',
      yardLine: null,
      isFinal: false,
    };

    const html = renderToStaticMarkup(
      React.createElement(LiveGametrackStream, { games: [fallbackCard], weekNumber: 15 })
    );

    expect(html).toContain('KC');
    expect(html).toContain('BUF');
    expect(html).not.toContain('Line:');
    expect(html).not.toContain('Ball on 50 YD');
    expect(html).not.toContain('ball:');
  });

  it('Fix 1: LiveGametrackStream renders Line and situation when real values are present', () => {
    const realCard: LiveGameflowCardData = {
      gameId: '401872998',
      awayTeam: 'DET',
      homeTeam: 'GB',
      awayScore: 21,
      homeScore: 17,
      spread: -2.5,
      quarter: 'Q3',
      timeRemaining: '07:45',
      possession: 'DET',
      downAndDistance: '2nd & 6',
      yardLine: 32,
      isFinal: false,
    };

    const html = renderToStaticMarkup(
      React.createElement(LiveGametrackStream, { games: [realCard], weekNumber: 15 })
    );

    expect(html).toContain('Line: -2.5');
    expect(html).toContain('DET ball: 2nd &amp; 6 (Ball on 32 YD)');
  });

  it('Fix 1 & 2: DB fallback mapper in LiveGametrackStream.tsx uses null for spread and yardLine instead of 0 and 50', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../client/src/components/matrix/LiveGametrackStream.tsx'),
      'utf8'
    );
    expect(src).toContain('spread: null,');
    expect(src).toContain('yardLine: null,');
    expect(src).not.toContain('yardLine: 50,');
  });

  it('Fix 2: LiveGametrackStream does not trigger RED ZONE when yardLine is null, and triggers when yardLine <= 20', () => {
    const nullYardLineCard: LiveGameflowCardData = {
      gameId: '401872997',
      awayTeam: 'SF',
      homeTeam: 'LAR',
      awayScore: 7,
      homeScore: 7,
      spread: null,
      quarter: 'LIVE',
      timeRemaining: '',
      possession: '',
      downAndDistance: '',
      yardLine: null,
      isFinal: false,
    };

    const htmlNull = renderToStaticMarkup(
      React.createElement(LiveGametrackStream, { games: [nullYardLineCard], weekNumber: 15 })
    );
    expect(htmlNull).not.toContain('RED ZONE');

    const redZoneCard: LiveGameflowCardData = {
      ...nullYardLineCard,
      gameId: '401872996',
      possession: 'SF',
      downAndDistance: '1st & Goal',
      yardLine: 12,
    };

    const htmlRedZone = renderToStaticMarkup(
      React.createElement(LiveGametrackStream, { games: [redZoneCard], weekNumber: 15 })
    );
    expect(htmlRedZone).toContain('RED ZONE');
  });

  it('Fix 4: evaluateSlateLockSummary counts a game with kickoff in the past and status still SCHEDULED as locked, not open', () => {
    const nowMs = new Date('2026-12-20T20:00:00Z').getTime();
    const pastKickoffStillScheduled = {
      id: 'game-past-scheduled',
      kickoffTime: '2026-12-20T18:00:00Z', // 2 hours in the past
      status: 'SCHEDULED',
    };

    const summary = evaluateSlateLockSummary([pastKickoffStillScheduled], [], 0, nowMs);

    expect(summary.openCount).toBe(0);
    expect(summary.lockedCount).toBe(1);
    expect(summary.allGamesLocked).toBe(true);
    expect(summary.lockBadgeText).toBe('ALL GAMES LOCKED');
  });
});
