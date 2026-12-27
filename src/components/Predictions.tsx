import { useState } from 'react';
import { Lock, Target, Trophy, CheckCircle2 } from 'lucide-react';
import type {
  LeaderboardEntry,
  MatchScoreboard,
  PredictionBucket,
  PredictionRecord,
  User,
} from '../../shared/types.ts';
import { ApiError, api } from '../api.ts';

interface PredictionsProps {
  matchId: string;
  scoreboard: MatchScoreboard;
  user: User | null;
  predictions: PredictionRecord[];
  leaderboard: LeaderboardEntry[];
  onRequireAuth: () => void;
  onPredicted: (prediction: PredictionRecord) => void;
}

const BUCKETS: Array<{ value: PredictionBucket; label: string; desc: string }> = [
  { value: '0-5', label: '0–5', desc: 'Quiet over' },
  { value: '6-10', label: '6–10', desc: 'Steady over' },
  { value: '11+', label: '11+', desc: 'Big over!' },
];

export function Predictions({
  matchId,
  scoreboard,
  user,
  predictions,
  leaderboard,
  onRequireAuth,
  onPredicted,
}: PredictionsProps) {
  const [selected, setSelected] = useState<PredictionBucket>('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  const nextTarget = scoreboard.nextPredictableOver;
  const existingForNext = nextTarget
    ? predictions.find(
        (p) =>
          p.cycle === scoreboard.cycle &&
          p.innings === nextTarget.innings &&
          p.over === nextTarget.over
      )
    : undefined;

  const handleSubmit = async () => {
    if (!user) {
      onRequireAuth();
      return;
    }
    if (!nextTarget) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await api.predict(matchId, nextTarget.innings, nextTarget.over, selected);
      onPredicted(res.prediction);
      setFeedback({
        type: 'success',
        text: `Locked in "${selected}" for Inn ${nextTarget.innings}, Over ${nextTarget.over}! (+10 exact, +3 adjacent)`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Could not save prediction.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="stack-sm">
      <section className="card" aria-label="Predict next over runs">
        <div className="card-header">
          <h2 className="card-title">
            <Target size={15} color="#10b981" aria-hidden="true" />
            Over Predictor
          </h2>
          <span className="muted">10 pts exact · 3 pts adjacent</span>
        </div>

        <div className="card-body">
          {nextTarget ? (
            <>
              <div className="row-between">
                <span style={{ fontSize: '0.84rem', fontWeight: 600 }}>
                  Innings {nextTarget.innings} · Over {nextTarget.over}
                </span>
                <span className="ai-pill grounded">
                  {existingForNext ? 'Predicted' : 'Open'}
                </span>
              </div>

              {existingForNext ? (
                <div className="alert success" style={{ marginTop: 10 }}>
                  <CheckCircle2 size={13} style={{ verticalAlign: -2, marginRight: 5 }} />
                  Your pick: <strong>{existingForNext.bucket} runs</strong> — locks until the over finishes!
                </div>
              ) : (
                <>
                  <div className="bucket-grid" role="radiogroup" aria-label="Select runs bucket">
                    {BUCKETS.map((b) => (
                      <button
                        key={b.value}
                        type="button"
                        role="radio"
                        aria-checked={selected === b.value}
                        className={`bucket-btn ${selected === b.value ? 'selected' : ''}`}
                        onClick={() => setSelected(b.value)}
                      >
                        <span className="bucket-val tabular">{b.label}</span>
                        <span className="bucket-sub">{b.desc}</span>
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ width: '100%' }}
                    disabled={submitting}
                    onClick={handleSubmit}
                  >
                    {user
                      ? submitting
                        ? 'Locking pick...'
                        : `Lock "${selected}" for Over ${nextTarget.over}`
                      : 'Sign in to predict'}
                  </button>
                </>
              )}
            </>
          ) : (
            <div className="empty-state" style={{ padding: '14px 8px' }}>
              <Lock size={16} style={{ verticalAlign: -3, marginRight: 6 }} />
              No upcoming overs left in this match cycle. Next cycle starts automatically!
            </div>
          )}

          {feedback && <div className={`alert ${feedback.type}`}>{feedback.text}</div>}

          {user && predictions.length > 0 && (
            <>
              <div className="divider" />
              <div className="over-label" style={{ marginBottom: 6 }}>Your Recent Picks</div>
              <div className="stack-sm">
                {predictions.slice(0, 5).map((p) => (
                  <div key={p.id} className="leaderboard-row tabular" style={{ marginBottom: 0 }}>
                    <span style={{ flex: 1 }}>
                      Inn {p.innings} · O{p.over} — pick <strong>{p.bucket}</strong>
                    </span>
                    {p.status === 'scored' ? (
                      <span
                        className={`ai-pill ${
                          p.points === 10 ? 'grounded' : p.points === 3 ? 'refused' : ''
                        }`}
                      >
                        {p.actualRuns}r ({p.actualBucket}) · +{p.points}
                      </span>
                    ) : (
                      <span className="muted">Pending</span>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </section>

      <section className="card" aria-label="Prediction leaderboard">
        <div className="card-header">
          <h2 className="card-title">
            <Trophy size={15} color="#f59e0b" aria-hidden="true" />
            Live Leaderboard
          </h2>
          <span className="muted tabular">{leaderboard.length} fans</span>
        </div>
        <div className="card-body">
          {leaderboard.length === 0 ? (
            <div className="empty-state" style={{ padding: '14px 8px' }}>
              No predictions yet. Be the first fan on the board!
            </div>
          ) : (
            leaderboard.slice(0, 12).map((entry) => (
              <div key={entry.userId} className="leaderboard-row tabular">
                <span className={`rank-badge ${entry.rank <= 3 ? `r${entry.rank}` : ''}`}>
                  {entry.rank}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {entry.userName}
                  </div>
                  <div className="muted" style={{ fontSize: '0.69rem' }}>
                    {entry.exactHits} exact · {entry.adjacentHits} close · {entry.scoredPredictions}/{entry.totalPredictions} scored
                  </div>
                </div>
                <strong style={{ color: '#10b981', fontSize: '0.92rem' }}>
                  {entry.points}
                </strong>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
