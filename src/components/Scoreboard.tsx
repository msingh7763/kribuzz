import { MapPin, PauseCircle } from 'lucide-react';
import type { MatchScoreboard } from '../../shared/types.ts';

interface ScoreboardProps {
  scoreboard: MatchScoreboard;
}

export function Scoreboard({ scoreboard }: ScoreboardProps) {
  const activeInn =
    scoreboard.inningsScores.find((s) => s.innings === scoreboard.innings) ||
    scoreboard.inningsScores[0];
  const firstInn = scoreboard.innings === 2 ? scoreboard.inningsScores[0] : null;
  const maxOverRuns = Math.max(
    12,
    ...(activeInn?.overSummaries.map((o) => o.runs) || [0])
  );

  const battingColor =
    activeInn?.battingTeam === scoreboard.match.teamA
      ? scoreboard.match.teamAColor
      : scoreboard.match.teamBColor;

  return (
    <section
      className="scoreboard"
      aria-label="Live match scoreboard"
      aria-live="polite"
    >
      <div className="sb-top">
        <div>
          <div className="sb-meta">
            <span>{scoreboard.match.format}</span>
            <span>·</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <MapPin size={12} aria-hidden="true" />
              {scoreboard.match.venue}
            </span>
            {scoreboard.cycle > 1 && (
              <>
                <span>·</span>
                <span>Loop #{scoreboard.cycle}</span>
              </>
            )}
            {scoreboard.simulatorPaused && (
              <span className="ai-pill refused">
                <PauseCircle size={10} /> Paused
              </span>
            )}
          </div>

          <div className="sb-scores">
            <span className="sb-team-badge">
              <span className="team-dot" style={{ background: battingColor }} />
              {activeInn?.battingTeam}
            </span>
            <span className="sb-main-score tabular">
              {activeInn?.runs ?? 0}/{activeInn?.wickets ?? 0}
            </span>
            <span className="sb-overs tabular">
              ({activeInn?.oversDisplay ?? '0.0'} / {scoreboard.match.totalOvers}.0 ov)
            </span>
          </div>

          <div className="sb-rates tabular">
            <span>
              CRR <strong>{(activeInn?.runRate ?? 0).toFixed(2)}</strong>
            </span>
            {scoreboard.target !== null && (
              <span>
                Target <strong>{scoreboard.target}</strong>
              </span>
            )}
            {scoreboard.requiredRunRate !== null && (
              <span>
                RRR <strong>{scoreboard.requiredRunRate.toFixed(2)}</strong>
              </span>
            )}
            {scoreboard.target !== null && !scoreboard.winner && (
              <span>
                Balls Left <strong>{scoreboard.ballsRemaining}</strong>
              </span>
            )}
          </div>

          <div className="sb-status">{scoreboard.statusText}</div>
        </div>

        {firstInn && (
          <div className="sb-first-inn tabular">
            <div className="muted" style={{ marginBottom: 2 }}>1st Innings</div>
            <strong>
              {firstInn.battingTeam === scoreboard.match.teamA
                ? scoreboard.match.teamAShort
                : scoreboard.match.teamBShort}{' '}
              {firstInn.runs}/{firstInn.wickets}
            </strong>{' '}
            <span>({firstInn.oversDisplay})</span>
          </div>
        )}
      </div>

      <div className="sb-grid">
        {/* Current Batters */}
        <div>
          <table className="sb-mini-table" aria-label="Current batters">
            <thead>
              <tr>
                <th>Batter</th>
                <th>R</th>
                <th>B</th>
                <th>4s</th>
                <th>6s</th>
                <th>SR</th>
              </tr>
            </thead>
            <tbody>
              {scoreboard.currentBatters.length > 0 ? (
                scoreboard.currentBatters.map((b) => (
                  <tr key={b.name} className="tabular">
                    <td>
                      {b.name}
                      {b.isOnStrike && (
                        <span className="strike-star" aria-label="on strike">*</span>
                      )}
                    </td>
                    <td><strong>{b.runs}</strong></td>
                    <td>{b.balls}</td>
                    <td>{b.fours}</td>
                    <td>{b.sixes}</td>
                    <td>{b.strikeRate.toFixed(0)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={6} className="muted" style={{ textAlign: 'left', fontWeight: 400 }}>
                    Waiting for next ball...
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Current Bowler + This Over */}
        <div className="stack-sm">
          {scoreboard.currentBowler ? (
            <table className="sb-mini-table" aria-label="Current bowler">
              <thead>
                <tr>
                  <th>Bowler</th>
                  <th>O</th>
                  <th>R</th>
                  <th>W</th>
                  <th>ECON</th>
                </tr>
              </thead>
              <tbody>
                <tr className="tabular">
                  <td>{scoreboard.currentBowler.name}</td>
                  <td>{scoreboard.currentBowler.overs}</td>
                  <td>{scoreboard.currentBowler.runs}</td>
                  <td><strong>{scoreboard.currentBowler.wickets}</strong></td>
                  <td>{scoreboard.currentBowler.economy.toFixed(1)}</td>
                </tr>
              </tbody>
            </table>
          ) : null}

          <div className="this-over-row" aria-label="This over deliveries">
            <span className="over-label">This Over</span>
            {scoreboard.thisOver.length > 0 ? (
              scoreboard.thisOver.map((tag, idx) => (
                <span key={`${tag}-${idx}`} className={`ball-badge tag-${tag} tabular`}>
                  {tag === '0' ? '•' : tag}
                </span>
              ))
            ) : (
              <span className="muted">New over about to begin</span>
            )}
          </div>
        </div>

        {/* Mini Over-by-Over Run Bars */}
        {activeInn && activeInn.overSummaries.length > 0 && (
          <div aria-label="Runs per over chart">
            <div className="over-label" style={{ marginBottom: 4 }}>Runs / Over</div>
            <div className="mini-chart">
              {activeInn.overSummaries.map((o) => {
                const h = Math.max(5, Math.round((o.runs / maxOverRuns) * 34));
                return (
                  <div
                    key={o.over}
                    className="mini-bar-col"
                    title={`Over ${o.over}: ${o.runs} runs, ${o.wickets} wk`}
                  >
                    <div
                      className={`mini-bar ${o.runs >= 11 ? 'high' : ''}`}
                      style={{ height: `${h}px` }}
                    />
                    <span className="mini-bar-lbl tabular">O{o.over}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
