import { useState } from 'react';
import { Pause, Play, RotateCcw, Shield, Zap } from 'lucide-react';
import { ApiError, api } from '../api.ts';

interface AdminPanelProps {
  matchId: string;
  isPaused: boolean;
}

export function AdminPanel({ matchId, isPaused }: AdminPanelProps) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const run = async (label: string, payload: Parameters<typeof api.simulate>[1]) => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await api.simulate(matchId, payload);
      setMsg({ type: 'success', text: `${label} (${res.status})` });
    } catch (err) {
      setMsg({ type: 'error', text: err instanceof ApiError ? err.message : 'Simulation failed.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card" aria-label="Admin ball simulator controls">
      <div className="card-header">
        <h2 className="card-title">
          <Shield size={15} color="#f59e0b" aria-hidden="true" />
          Admin Ball Simulator
        </h2>
        <span className="ai-pill refused">Admin Only</span>
      </div>
      <div className="card-body">
        <p className="muted" style={{ marginTop: 0 }}>
          Inject live deliveries into <code>{matchId}</code> via <code>POST /api/matches/{matchId}/simulate</code>.
        </p>

        <div className="admin-grid">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run('Random Ball', { action: 'ball' })}>
            <Zap size={13} /> Next Ball
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => run('Dot Ball', { runs: 0 })}>
            Dot (0)
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => run('Single', { runs: 1 })}>
            Single (1)
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => run('FOUR', { runs: 4 })}>
            FOUR (4)
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => run('SIX', { runs: 6 })}>
            SIX (6)
          </button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => run('WICKET', { isWicket: true, wicketType: 'bowled' })}>
            WICKET
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => run('Wide', { extraType: 'wide', runs: 1 })}>
            Wide
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => run('No Ball', { extraType: 'noball', runs: 1 })}>
            No Ball
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => run('Complete Over', { count: 6 })}>
            +6 Balls
          </button>
          {isPaused ? (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => run('Resume Loop', { action: 'resume' })}>
              <Play size={13} /> Resume
            </button>
          ) : (
            <button type="button" className="btn" disabled={busy} onClick={() => run('Pause Loop', { action: 'pause' })}>
              <Pause size={13} /> Pause
            </button>
          )}
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => run('Reset Match Cycle', { action: 'reset' })}>
            <RotateCcw size={13} /> New Cycle
          </button>
        </div>

        {msg && <div className={`alert ${msg.type}`}>{msg.text}</div>}
      </div>
    </section>
  );
}
