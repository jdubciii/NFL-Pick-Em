import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CompactPicksList } from '../client/src/components/picks/CompactPicksList';
import { SwipePickDeck } from '../client/src/components/picks/SwipePickDeck';
import { resolveFinalPickOutcome } from '../client/src/components/picks/finalPickOutcome';

function renderList(opts: {
  selectedTeam: string;
  awayScore: number;
  homeScore: number;
  spread?: string;
  favoriteLine?: string | null;
}) {
  return renderToStaticMarkup(
    React.createElement(CompactPicksList, {
      games: [{
        gameId: 'wk16-hou-phi',
        awayTeam: 'HOU',
        homeTeam: 'PHI',
        kickoffTime: 'Thu 6:15 PM',
        isLocked: true,
        gameStatus: 'FINAL',
        awayScore: opts.awayScore,
        homeScore: opts.homeScore,
        spread: opts.spread,
        favoriteLine: opts.favoriteLine,
      }],
      selectedPicks: { 'wk16-hou-phi': opts.selectedTeam },
      onSelectTeam: () => undefined,
    }),
  );
}

function renderSwipe(opts: {
  selectedTeam: string;
  awayScore: number;
  homeScore: number;
  spread?: string;
  favoriteLine?: string | null;
}) {
  return renderToStaticMarkup(
    React.createElement(SwipePickDeck, {
      matchups: [{
        id: 'wk16-hou-phi',
        gameId: 'wk16-hou-phi',
        awayTeam: 'HOU',
        homeTeam: 'PHI',
        startTime: 'Thu 6:15 PM',
        gameStatus: 'FINAL',
        isLocked: true,
        awayScore: opts.awayScore,
        homeScore: opts.homeScore,
        spread: opts.spread,
        favoriteLine: opts.favoriteLine,
        selectedTeam: opts.selectedTeam,
      }],
      onSelectPick: () => undefined,
    }),
  );
}

describe('Final pick WIN/LOSS/PUSH labels reflect spread result', () => {
  it('Week 16 HOU 17 at PHI 13 (homeSpread +7.5): HOU pick LOSS, PHI pick WIN (+1) in List and Swipe', () => {
    expect(resolveFinalPickOutcome({
      isFinal: true,
      selectedTeam: 'HOU',
      awayTeam: 'HOU',
      homeTeam: 'PHI',
      awayScore: 17,
      homeScore: 13,
      spread: '7.5',
      favoriteLine: 'HOU -7.5 / PHI +7.5',
    })).toBe('LOSS');

    expect(resolveFinalPickOutcome({
      isFinal: true,
      selectedTeam: 'PHI',
      awayTeam: 'HOU',
      homeTeam: 'PHI',
      awayScore: 17,
      homeScore: 13,
      spread: '7.5',
      favoriteLine: 'HOU -7.5 / PHI +7.5',
    })).toBe('WIN');

    const listHou = renderList({ selectedTeam: 'HOU', awayScore: 17, homeScore: 13, spread: '7.5', favoriteLine: 'HOU -7.5 / PHI +7.5' });
    expect(listHou).toContain('✘ LOSS');
    expect(listHou).not.toContain('WIN (+1)');

    const listPhi = renderList({ selectedTeam: 'PHI', awayScore: 17, homeScore: 13, spread: '7.5', favoriteLine: 'HOU -7.5 / PHI +7.5' });
    expect(listPhi).toContain('✔ WIN (+1)');
    expect(listPhi).not.toContain('LOSS');

    const swipeHou = renderSwipe({ selectedTeam: 'HOU', awayScore: 17, homeScore: 13, spread: '7.5', favoriteLine: 'HOU -7.5 / PHI +7.5' });
    expect(swipeHou).toContain('✘ LOSS');
    expect(swipeHou).toContain('RESULT: <strong class="text-rose-400">LOSS</strong> (HOU)');
    expect(swipeHou).not.toContain('WIN (+1)');

    const swipePhi = renderSwipe({ selectedTeam: 'PHI', awayScore: 17, homeScore: 13, spread: '7.5', favoriteLine: 'HOU -7.5 / PHI +7.5' });
    expect(swipePhi).toContain('✔ WIN (+1)');
    expect(swipePhi).toContain('RESULT: <strong class="text-emerald-400">WIN (+1)</strong> (PHI)');
    expect(swipePhi).not.toContain('LOSS');
  });

  it('Favorite covers: HOU 24 at PHI 13 (homeSpread +7.5): HOU WIN (+1), PHI LOSS', () => {
    const listHou = renderList({ selectedTeam: 'HOU', awayScore: 24, homeScore: 13, spread: '7.5', favoriteLine: 'HOU -7.5 / PHI +7.5' });
    expect(listHou).toContain('✔ WIN (+1)');

    const listPhi = renderList({ selectedTeam: 'PHI', awayScore: 24, homeScore: 13, spread: '7.5', favoriteLine: 'HOU -7.5 / PHI +7.5' });
    expect(listPhi).toContain('✘ LOSS');

    const swipeHou = renderSwipe({ selectedTeam: 'HOU', awayScore: 24, homeScore: 13, spread: '7.5', favoriteLine: 'HOU -7.5 / PHI +7.5' });
    expect(swipeHou).toContain('✔ WIN (+1)');
    expect(swipeHou).toContain('RESULT: <strong class="text-emerald-400">WIN (+1)</strong> (HOU)');

    const swipePhi = renderSwipe({ selectedTeam: 'PHI', awayScore: 24, homeScore: 13, spread: '7.5', favoriteLine: 'HOU -7.5 / PHI +7.5' });
    expect(swipePhi).toContain('✘ LOSS');
    expect(swipePhi).toContain('RESULT: <strong class="text-rose-400">LOSS</strong> (PHI)');
  });

  it('Exact push: HOU 21 at PHI 13 (homeSpread +8): PUSH (+0.5) for either pick', () => {
    for (const selectedTeam of ['HOU', 'PHI']) {
      expect(resolveFinalPickOutcome({
        isFinal: true,
        selectedTeam,
        awayTeam: 'HOU',
        homeTeam: 'PHI',
        awayScore: 21,
        homeScore: 13,
        spread: '8',
      })).toBe('PUSH');

      const listHtml = renderList({ selectedTeam, awayScore: 21, homeScore: 13, spread: '8' });
      expect(listHtml).toContain('PUSH (+0.5)');
      expect(listHtml).not.toContain('WIN (+1)');
      expect(listHtml).not.toContain('LOSS');

      const swipeHtml = renderSwipe({ selectedTeam, awayScore: 21, homeScore: 13, spread: '8' });
      expect(swipeHtml).toContain('PUSH (+0.5)');
      expect(swipeHtml).toContain(`RESULT: <strong class="text-amber-400">PUSH (+0.5)</strong> (${selectedTeam})`);
      expect(swipeHtml).not.toContain('WIN (+1)');
      expect(swipeHtml).not.toContain('LOSS');
    }
  });

  it('No-spread straight-up final still uses straight-up winner (and tie)', () => {
    expect(renderList({ selectedTeam: 'HOU', awayScore: 17, homeScore: 13 })).toContain('✔ WIN (+1)');
    expect(renderList({ selectedTeam: 'PHI', awayScore: 17, homeScore: 13 })).toContain('✘ LOSS');
    expect(renderSwipe({ selectedTeam: 'HOU', awayScore: 17, homeScore: 13 })).toContain('✔ WIN (+1)');
    expect(renderSwipe({ selectedTeam: 'PHI', awayScore: 17, homeScore: 13 })).toContain('✘ LOSS');
    expect(renderSwipe({ selectedTeam: 'HOU', awayScore: 17, homeScore: 17 })).toContain('FINAL TIE (HOU)');
  });

  it('Missing or invalid numeric spread on a spread game fails closed without claiming WIN/LOSS/PUSH', () => {
    // Missing numeric spread when favoriteLine is present
    expect(resolveFinalPickOutcome({
      isFinal: true,
      selectedTeam: 'HOU',
      awayTeam: 'HOU',
      homeTeam: 'PHI',
      awayScore: 17,
      homeScore: 13,
      spread: undefined,
      favoriteLine: 'HOU -7.5 / PHI +7.5',
    })).toBe('UNKNOWN');

    const listMissing = renderList({
      selectedTeam: 'HOU',
      awayScore: 17,
      homeScore: 13,
      spread: undefined,
      favoriteLine: 'HOU -7.5 / PHI +7.5',
    });
    expect(listMissing).not.toContain('WIN (+1)');
    expect(listMissing).not.toContain('LOSS');
    expect(listMissing).not.toContain('PUSH (+0.5)');

    const swipeMissing = renderSwipe({
      selectedTeam: 'HOU',
      awayScore: 17,
      homeScore: 13,
      spread: undefined,
      favoriteLine: 'HOU -7.5 / PHI +7.5',
    });
    expect(swipeMissing).not.toContain('WIN (+1)');
    expect(swipeMissing).not.toContain('LOSS');
    expect(swipeMissing).not.toContain('PUSH (+0.5)');
    expect(swipeMissing).toContain('RESULT: FINAL (HOU)');

    // Non-finite spread string
    expect(resolveFinalPickOutcome({
      isFinal: true,
      selectedTeam: 'HOU',
      awayTeam: 'HOU',
      homeTeam: 'PHI',
      awayScore: 17,
      homeScore: 13,
      spread: 'not-a-number',
      favoriteLine: 'HOU -7.5 / PHI +7.5',
    })).toBe('UNKNOWN');
  });
});
