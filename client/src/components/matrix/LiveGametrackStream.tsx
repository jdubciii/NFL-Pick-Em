import React, { useState, useEffect } from 'react';
import { fetchLiveNFLScores, processLiveScoreUpdate, LiveGame } from '../../services/liveScoreService';
import { getCurrentNFLWeek } from '../../services/nflCalendarService';
import { supabase } from '../../lib/supabase';

export interface LiveGameflowCardData {
  gameId: string;
  awayTeam: string;
  homeTeam: string;
  awayScore: number;
  homeScore: number;
  spread: number | null;
  quarter: string;
  timeRemaining: string;
  possession: string;
  downAndDistance: string;
  yardLine: number | null; // <= 20 is red zone
  isFinal: boolean;
}

interface LiveGametrackStreamProps {
  games?: (LiveGame | LiveGameflowCardData)[];
  weekNumber?: number;
}

type GametrackGame = LiveGame | LiveGameflowCardData;

export function sortGametrackGames(games: GametrackGame[]): GametrackGame[] {
  const statusRank = (game: GametrackGame): number => {
    if ('status' in game) {
      return game.status === 'FINAL' ? 0 : game.status === 'SCHEDULED' ? 2 : 1;
    }
    return game.isFinal ? 0 : 1;
  };

  const kickoffTime = (game: GametrackGame): number => {
    if (!('status' in game)) return Number.POSITIVE_INFINITY;
    for (const candidate of [game.dateTime, game.kickoffTime]) {
      const value = Date.parse(candidate || '');
      if (Number.isFinite(value)) return value;
    }
    return Number.POSITIVE_INFINITY;
  };

  return games
    .map((game, index) => ({ game, index, rank: statusRank(game), kickoff: kickoffTime(game) }))
    .sort((a, b) =>
      a.rank - b.rank ||
      (a.kickoff === b.kickoff ? a.index - b.index : a.kickoff < b.kickoff ? -1 : 1)
    )
    .map(({ game }) => game);
}


function formatKickoffAZ(iso?: string): string | null {
  if (!iso) return null;
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Phoenix', weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(d);
  } catch (_) { return null; }
}

export const LiveGametrackStream: React.FC<LiveGametrackStreamProps> = ({
  games: propGames,
  weekNumber = getCurrentNFLWeek()
}) => {
  const [liveGames, setLiveGames] = useState<LiveGame[]>([]);
  const [dbGames, setDbGames] = useState<LiveGameflowCardData[]>([]);

  useEffect(() => {
    let isMounted = true;

    const loadEspn = () => {
      fetchLiveNFLScores(weekNumber).then((data) => {
        if (isMounted) {
          setLiveGames((prev) => processLiveScoreUpdate(prev, data));
        }
      }).catch(() => {});
    };

    // Fallback: if the direct ESPN fetch comes back empty (seen Dec 6, 2026),
    // show the persisted games table, which the backend poller keeps live.
    const loadDbFallback = async () => {
      try {
        const { data, error } = await supabase
          .from('games')
          .select('external_game_id, home_team_id, away_team_id, status, home_score, away_score, kickoff_time')
          .eq('season', 2026)
          .eq('season_type', 2)
          .eq('week', weekNumber)
          .order('kickoff_time', { ascending: true });
        if (!isMounted || error || !Array.isArray(data)) return;
        const mapped: LiveGameflowCardData[] = data
          .filter((g: any) => g.status === 'IN_PROGRESS' || g.status === 'FINAL')
          .map((g: any) => ({
            gameId: String(g.external_game_id),
            awayTeam: g.away_team_id,
            homeTeam: g.home_team_id,
            awayScore: g.away_score ?? 0,
            homeScore: g.home_score ?? 0,
            spread: null,
            quarter: g.status === 'FINAL' ? 'FINAL' : 'LIVE',
            timeRemaining: '',
            possession: '',
            downAndDistance: '',
            yardLine: null,
            isFinal: g.status === 'FINAL',
          }));
        setDbGames(mapped);
      } catch (_) {}
    };

    loadEspn();
    loadDbFallback();

    const interval = setInterval(() => {
      loadEspn();
      loadDbFallback();
    }, 30000);

    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [weekNumber]);

  const activeGames: (LiveGame | LiveGameflowCardData)[] =
    liveGames.length > 0
      ? liveGames
      : propGames && propGames.length > 0
        ? propGames
        : dbGames;
  const sortedGames = sortGametrackGames(activeGames);

  const allFinal =
    activeGames.length > 0 &&
    activeGames.every((item) => {
      const isEspnGame = 'homeTeam' in item && typeof item.homeTeam === 'object';
      return isEspnGame
        ? (item as LiveGame).status === 'FINAL'
        : (item as LiveGameflowCardData).isFinal;
    });

  const allUpcoming =
    activeGames.length > 0 &&
    activeGames.every((item) => {
      const isEspnGame = 'homeTeam' in item && typeof item.homeTeam === 'object';
      return isEspnGame
        ? (item as LiveGame).status === 'SCHEDULED'
        : !(item as LiveGameflowCardData).isFinal;
    });

  if (!activeGames || activeGames.length === 0) {
    if (weekNumber < getCurrentNFLWeek()) {
      return (
        <div className="flex flex-col items-center justify-center p-8 text-center border border-dashed border-slate-800 rounded-xl bg-slate-900/40 my-4 font-mono">
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-zinc-800 border border-zinc-700 text-zinc-400 text-xs font-semibold mb-2">
            <span>WEEK {weekNumber} FINAL</span>
          </div>
          <p className="text-zinc-500 text-xs">All Week {weekNumber} games have concluded.</p>
        </div>
      );
    }

    return (
      <div className="flex flex-col items-center justify-center p-8 text-center border border-dashed border-slate-800 rounded-xl bg-slate-900/40 my-4 font-mono">
        <p className="text-slate-400 text-xs">Live drive progression and red zone telemetry activate at kickoff.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3 font-mono">
      <div className="flex items-center justify-between px-1 mb-1">
        {allFinal ? (
          <span className="text-xs font-black tracking-widest text-zinc-400 uppercase">
            🏈 WEEK {weekNumber} FINAL SCORES
          </span>
        ) : allUpcoming ? (
          <span className="text-xs font-black tracking-widest text-cyan-400 uppercase">
            🏈 WEEK {weekNumber} SLATE
          </span>
        ) : (
          <>
            <span className="text-xs font-black tracking-widest text-emerald-400 uppercase">
              🏈 LIVE GAMETRACK &amp; DRIVE PROGRESSION
            </span>
            <span className="text-xs text-emerald-400 flex items-center gap-1 font-bold">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              ESPN LIVE FEED
            </span>
          </>
        )}
      </div>

      {sortedGames.map((item) => {
        const isEspnGame = 'homeTeam' in item && typeof item.homeTeam === 'object';

        const gameId = isEspnGame ? (item as LiveGame).id : (item as LiveGameflowCardData).gameId;
        const awayCode = isEspnGame ? (item as LiveGame).awayTeam.code : (item as LiveGameflowCardData).awayTeam;
        const homeCode = isEspnGame ? (item as LiveGame).homeTeam.code : (item as LiveGameflowCardData).homeTeam;
        const awayScore = isEspnGame ? (item as LiveGame).awayTeam.score : (item as LiveGameflowCardData).awayScore;
        const homeScore = isEspnGame ? (item as LiveGame).homeTeam.score : (item as LiveGameflowCardData).homeScore;
        const espnGame = item as LiveGame;
        const isFinal = isEspnGame
          ? espnGame.status === 'FINAL'
          : (item as LiveGameflowCardData).isFinal;
        const isScheduled = isEspnGame && espnGame.status === 'SCHEDULED';
        const isHalftime = isEspnGame && (
          espnGame.displayClock === 'HALFTIME' ||
          espnGame.clock === 'HALFTIME' ||
          espnGame.periodLabel === 'HALF'
        );
        const cardData = item as LiveGameflowCardData;
        const isRedZone = isEspnGame
          ? Boolean(espnGame.isRedZone)
          : cardData.yardLine !== null && cardData.yardLine <= 20 && !isFinal;
        const timeHeader = isEspnGame
          ? isFinal
            ? 'FINAL'
            : isHalftime
            ? 'HALFTIME'
            : isScheduled
            ? 'SCHEDULED'
            : `${(espnGame.period && espnGame.period >= 5) ? 'OT' : (espnGame.periodLabel || (espnGame.period ? `Q${espnGame.period}` : 'LIVE'))} - ${espnGame.displayClock || espnGame.clock || ''}`
          : isFinal
          ? 'FINAL'
          : `${cardData.quarter === 'Q5' || cardData.quarter === '5' ? 'OT' : cardData.quarter} - ${cardData.timeRemaining}`;
        const trimmedPossession = isEspnGame ? '' : cardData.possession.trim();
        const trimmedDownAndDistance = isEspnGame ? '' : cardData.downAndDistance.trim();
        const hasRealSituation = !isEspnGame && (trimmedPossession.length > 0 || trimmedDownAndDistance.length > 0);
        const situation = isEspnGame
          ? espnGame.downDistanceText
          : hasRealSituation
          ? [
              trimmedPossession && trimmedDownAndDistance
                ? `${trimmedPossession} ball: ${trimmedDownAndDistance}`
                : trimmedPossession
                ? `${trimmedPossession} ball`
                : trimmedDownAndDistance,
              cardData.yardLine !== null ? `(Ball on ${cardData.yardLine} YD)` : '',
            ]
              .filter(Boolean)
              .join(' ')
          : '';

        return (
          <div
            key={gameId}
            className={`p-3.5 rounded-xl border transition-all ${
              isRedZone
                ? 'bg-rose-950/30 border-rose-500/80 shadow-[inset_0_0_20px_rgba(244,63,94,0.2)]'
                : 'bg-slate-900/90 border-slate-800'
            }`}
          >
            {/* Header: Quarter, Clock, Red Zone */}
            <div className="flex items-center justify-between text-[11px] mb-2 border-b border-slate-800 pb-1.5">
              <div className="flex items-center gap-1.5">
                {isHalftime ? (
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/50 text-amber-300 font-extrabold uppercase text-xs flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                    LIVE • HALFTIME
                  </span>
                ) : (
                  <>
                    <span
                      className={`w-2 h-2 rounded-full ${
                        isFinal ? 'bg-zinc-500' : isScheduled ? 'bg-amber-400' : 'bg-emerald-400 animate-pulse'
                      }`}
                    />
                    <span className="font-bold text-slate-300">{timeHeader}</span>
                  </>
                )}
              </div>
              {isRedZone && (
                <span className="text-xs px-1.5 py-0.5 rounded bg-rose-600 text-white font-black animate-pulse">
                  RED ZONE
                </span>
              )}
            </div>

            {/* Scoreboard Line */}
            <div className="flex items-center justify-between my-2 text-sm font-black">
              <div className="flex items-center gap-2">
                {isScheduled ? (
                  <span className="text-white">
                    {awayCode}{isEspnGame && espnGame.awayTeam?.record ? <span className="text-slate-400 font-bold text-xs"> {espnGame.awayTeam.record}</span> : null} <span className="text-slate-300 font-normal">@</span> {homeCode}{isEspnGame && espnGame.homeTeam?.record ? <span className="text-slate-400 font-bold text-xs"> {espnGame.homeTeam.record}</span> : null}
                  </span>
                ) : (
                  <>
                    <span className="text-white">
                      {awayCode} <span className="text-amber-400">{awayScore}</span>
                    </span>
                    <span className="text-slate-300 font-normal">@</span>
                    <span className="text-white">
                      {homeCode} <span className="text-amber-400">{homeScore}</span>
                    </span>
                  </>
                )}
              </div>
              {isScheduled ? (
                <span className="text-sm font-black text-white whitespace-nowrap">
                  {isEspnGame ? (formatKickoffAZ((item as LiveGame).dateTime) || 'Kickoff TBD') : 'Kickoff TBD'}
                </span>
              ) : isEspnGame ? (
                gameId ? (
                  <a
                    href={`https://www.espn.com/nfl/game/_/gameId/${gameId}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-cyan-400 hover:text-cyan-300 hover:underline font-bold transition flex items-center gap-1"
                    title={isFinal ? 'View game detail on ESPN' : 'View drive progression on ESPN'}
                  >
                    <span>{isFinal ? 'Game Detail' : 'Drive Progression'}</span>
                    <span className="text-[10px]">↗</span>
                  </a>
                ) : null
              ) : typeof cardData.spread === 'number' && Number.isFinite(cardData.spread) ? (
                <span className="text-xs text-cyan-400 font-bold">
                  Line: {cardData.spread > 0 ? `+${cardData.spread}` : cardData.spread}
                </span>
              ) : null}
            </div>

            {isEspnGame && espnGame.favoriteLine ? (
              <div className="text-xs text-slate-300 font-bold pt-1">
                {weekNumber === 9 ? 'Line' : 'FAV'}: {espnGame.favoriteLine}
              </div>
            ) : null}

            {/* Down, Distance & Possession Yard Line */}
            {!isFinal && situation && (
              <div className="flex items-center justify-between text-xs text-slate-400 pt-1 border-t border-slate-800/60">
                <span className="font-semibold text-slate-300">
                  🏈 {situation}
                </span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
export default LiveGametrackStream;
