import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchLiveNFLScores,
  getJackApprovedHomeSpread,
  getJackApprovedSpreadLine,
  getJackWeek16HomeSpread,
  getJackWeek16SpreadLine,
} from '../client/src/services/liveScoreService';
import { getApprovedHomeSpreadForWrapUp } from '../src/services/wrapUpEngine';

const approved = [
  { id: 'wk16-hou-phi', away: 'HOU', home: 'PHI', homeSpread: 7.5, line: 'HOU -7.5 / PHI +7.5' },
  { id: 'wk16-cin-ind', away: 'CIN', home: 'IND', homeSpread: 7.5, line: 'CIN -7.5 / IND +7.5' },
  { id: 'wk16-was-min', away: 'WAS', home: 'MIN', homeSpread: -7.5, line: 'WAS +7.5 / MIN -7.5' },
  { id: 'wk16-ari-no', away: 'ARI', home: 'NO', homeSpread: -6.5, line: 'ARI +6.5 / NO -6.5' },
];

afterEach(() => vi.unstubAllGlobals());

describe('Jack-supplied Week 16 display spreads', () => {
  it('returns the exact four approved Week 16 home spreads and display lines', () => {
    for (const game of approved) {
      expect(getJackWeek16HomeSpread(16, game.away, game.home, 2026)).toBe(game.homeSpread);
      expect(getJackWeek16SpreadLine(16, game.away, game.home, 2026)).toBe(game.line);
      expect(getJackApprovedHomeSpread(16, game.away, game.home, 2026)).toBe(game.homeSpread);
      expect(getJackApprovedSpreadLine(16, game.away, game.home, 2026)).toBe(game.line);
    }

    // WSH alias maps to WAS
    expect(getJackWeek16HomeSpread(16, 'WSH', 'MIN', 2026)).toBe(-7.5);
    expect(getJackWeek16SpreadLine(16, 'WSH', 'MIN', 2026)).toBe('WAS +7.5 / MIN -7.5');
    expect(getJackApprovedHomeSpread(16, 'WSH', 'MIN', 2026)).toBe(-7.5);
    expect(getJackApprovedSpreadLine(16, 'WSH', 'MIN', 2026)).toBe('WAS +7.5 / MIN -7.5');
  });

  it('returns null for GB@CHI across numeric spread, display line, and server wrap-up spread', () => {
    expect(getJackWeek16HomeSpread(16, 'GB', 'CHI', 2026)).toBeNull();
    expect(getJackWeek16SpreadLine(16, 'GB', 'CHI', 2026)).toBeNull();
    expect(getJackApprovedHomeSpread(16, 'GB', 'CHI', 2026)).toBeNull();
    expect(getJackApprovedSpreadLine(16, 'GB', 'CHI', 2026)).toBeNull();
    expect(getApprovedHomeSpreadForWrapUp(16, 'GB', 'CHI', 2026)).toBeNull();
  });

  it('puts favoriteLine on the four approved games in fetchLiveNFLScores(16), leaves GB@CHI null, and ignores feed odds', async () => {
    const events = [
      ...approved.map((g) => ({ id: g.id, away: g.away, home: g.home })),
      { id: 'wk16-gb-chi', away: 'GB', home: 'CHI' },
    ].map(({ id, away, home }) => ({
      id,
      date: '2026-12-27T18:00:00Z',
      competitions: [{
        odds: [{ details: 'feed line -99.5', spread: -99.5 }],
        competitors: [
          { homeAway: 'away', team: { abbreviation: away } },
          { homeAway: 'home', team: { abbreviation: home } },
        ],
      }],
    }));

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ season: { year: 2026 }, events }),
    }));

    const games = await fetchLiveNFLScores(16);
    expect(games).toHaveLength(5);

    for (const game of approved) {
      const result = games.find((g) => g.id === game.id);
      expect(result?.spread).toBe(game.homeSpread);
      expect(result?.favoriteLine).toBe(game.line);
    }

    const gbChi = games.find((g) => g.id === 'wk16-gb-chi');
    expect(gbChi?.spread).toBeNull();
    expect(gbChi?.favoriteLine).toBeNull();
  });

  it('returns the four numeric Week 16 home spreads from getApprovedHomeSpreadForWrapUp', () => {
    expect(getApprovedHomeSpreadForWrapUp(16, 'HOU', 'PHI', 2026)).toBe(7.5);
    expect(getApprovedHomeSpreadForWrapUp(16, 'CIN', 'IND', 2026)).toBe(7.5);
    expect(getApprovedHomeSpreadForWrapUp(16, 'WAS', 'MIN', 2026)).toBe(-7.5);
    expect(getApprovedHomeSpreadForWrapUp(16, 'WSH', 'MIN', 2026)).toBe(-7.5);
    expect(getApprovedHomeSpreadForWrapUp(16, 'ARI', 'NO', 2026)).toBe(-6.5);
  });
});
