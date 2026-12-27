import { ClipboardList, Sparkles } from 'lucide-react';
import type { MatchScoreboard } from '../../shared/types.ts';

interface ScorecardProps {
  scoreboard: MatchScoreboard;
}

export function Scorecard({ scoreboard }: ScorecardProps) {
  return (
    <div className="stack-sm">
      {scoreboard.inningsSummaries.length > 0 && (
        <section className="card" aria-label="AI innings summaries">
          <div className="card-header">
            <h2 className="card-title">
              <Sparkles size={15} color="#8b5cf6" aria-hidden="true" />
              AI Innings Highlights
            </h2>
          </div>
          <div className="card-body">
            {scoreboard.inningsSummaries.map((sum) => (
              <div key={`${sum.cycle}-${sum.innings}`} className="summary-box">
                <div className="row-between">
                  <strong style={{ fontSize: '0.86rem' }}>
                    Innings {sum.innings} · {sum.headline}
                  </strong>
                  <span className="ai-pill">{sum.source === 'llm' ? 'AI' : 'Grounded'}</span>
                </div>
                <ul>
                  {sum.highlights.map((h, i) => (
                    <li key={i}>{h}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}

      {scoreboard.inningsScores.map((inn) => (
        <section key={inn.innings} className="card" aria-label={`Innings ${inn.innings} scorecard`}>
          <div className="card-header">
            <h2 className="card-title">
              <ClipboardList size={15} color="#0ea5e9" aria-hidden="true" />
              {inn.battingTeam} — Innings {inn.innings}
            </h2>
            <span className="tabular" style={{ fontWeight: 700, fontSize: '0.88rem' }}>
              {inn.runs}/{inn.wickets}{' '}
              <span className="muted">({inn.oversDisplay} ov · RR {inn.runRate})</span>
            </span>
          </div>

          <div className="card-body">
            <div className="table-wrap">
              <table className="stats-table">
                <thead>
                  <tr>
                    <th>Batter</th>
                    <th>Status</th>
                    <th>R</th>
                    <th>B</th>
                    <th>4s</th>
                    <th>6s</th>
                    <th>SR</th>
                  </tr>
                </thead>
                <tbody>
                  {inn.batters.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="muted" style={{ textAlign: 'center' }}>
                        No batting entries yet.
                      </td>
                    </tr>
                  ) : (
                    inn.batters.map((b) => (
                      <tr key={b.name} className="tabular">
                        <td>
                          <strong>{b.name}</strong>
                          {b.isOnStrike && <span className="strike-star">*</span>}
                        </td>
                        <td className="muted" style={{ textAlign: 'left', fontSize: '0.74rem' }}>
                          {b.dismissal}
                        </td>
                        <td><strong>{b.runs}</strong></td>
                        <td>{b.balls}</td>
                        <td>{b.fours}</td>
                        <td>{b.sixes}</td>
                        <td>{b.strikeRate.toFixed(1)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="muted tabular" style={{ marginTop: 8 }}>
              <strong>Extras:</strong> {inn.extras.total} (wd {inn.extras.wides}, nb {inn.extras.noBalls}, b {inn.extras.byes}, lb {inn.extras.legByes})
            </div>

            {inn.bowlers.length > 0 && (
              <>
                <div className="divider" />
                <div className="table-wrap">
                  <table className="stats-table">
                    <thead>
                      <tr>
                        <th>Bowler</th>
                        <th>O</th>
                        <th>M</th>
                        <th>R</th>
                        <th>W</th>
                        <th>ECON</th>
                      </tr>
                    </thead>
                    <tbody>
                      {inn.bowlers.map((bw) => (
                        <tr key={bw.name} className="tabular">
                          <td>
                            <strong>{bw.name}</strong>
                            {bw.isCurrent && <span className="strike-star">*</span>}
                          </td>
                          <td>{bw.overs}</td>
                          <td>{bw.maidens}</td>
                          <td>{bw.runs}</td>
                          <td><strong>{bw.wickets}</strong></td>
                          <td>{bw.economy.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {inn.fallOfWickets.length > 0 && (
              <>
                <div className="divider" />
                <div className="over-label" style={{ marginBottom: 4 }}>Fall of Wickets</div>
                <div className="muted tabular" style={{ lineHeight: 1.6 }}>
                  {inn.fallOfWickets
                    .map((f) => `${f.wicketNumber}-${f.score} (${f.batter}, ${f.overs})`)
                    .join(' · ')}
                </div>
              </>
            )}

            {inn.overSummaries.length > 0 && (
              <>
                <div className="divider" />
                <div className="over-label" style={{ marginBottom: 6 }}>Over by Over</div>
                <div className="stack-sm">
                  {inn.overSummaries.map((o) => (
                    <div key={o.over} className="row-between tabular" style={{ fontSize: '0.78rem', gap: 10 }}>
                      <span>
                        <strong>Over {o.over}</strong>{' '}
                        <span className="muted">({o.bowler})</span>
                      </span>
                      <span style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {o.events.map((ev, idx) => (
                          <span
                            key={idx}
                            className={`ball-badge tag-${ev}`}
                            style={{ minWidth: 22, height: 22, fontSize: '0.66rem' }}
                          >
                            {ev === '0' ? '•' : ev}
                          </span>
                        ))}
                      </span>
                      <span style={{ fontWeight: 700, minWidth: 52, textAlign: 'right' }}>
                        {o.runs}r{o.wickets > 0 ? ` ${o.wickets}w` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
