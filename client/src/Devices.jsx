// Settings → Signed-in devices: where this account is signed in, with sign out for one or all the others.
import { useCallback, useEffect, useState } from 'react';
import { api, session, OfflineError } from './api.js';
import { useToast } from './ui.jsx';

const errText = (e) => (e instanceof OfflineError ? 'This needs an internet connection' : e.message);
function ago(iso) {
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 600) return 'active now';
  if (s < 3600) return `active ${Math.round(s / 60)} min ago`;
  if (s < 86400) return `active ${Math.round(s / 3600)} h ago`;
  return `active ${new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
}

export function DevicesPanel({ onUser }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api('GET', '/auth/sessions').then((d) => { setData(d); setError(null); }, (e) => setError(errText(e))), []);
  useEffect(() => { load(); }, [load]);

  async function signOutOne(s) {
    if (!confirm(`Sign out ${s.device}? It will need your password to sign in again.`)) return;
    setBusy(true);
    try { await api('DELETE', `/auth/sessions/${s.id}`); toast(`${s.device} signed out`); } catch (e) { toast(errText(e), 'error'); }
    setBusy(false);
    load();
  }

  async function signOutOthers() {
    if (!confirm('Sign out every other device? They will need your password to sign in again. Anything not yet synced on them stays there until they do.')) return;
    setBusy(true);
    try {
      const { token, user } = await api('POST', '/auth/sessions/sign-out-others');
      session.save(token, user);
      onUser(user);
      toast('Other devices signed out');
    } catch (e) { toast(errText(e), 'error'); }
    setBusy(false);
    load();
  }

  const others = data ? data.sessions.filter((s) => !s.current) : [];
  return (
    <section className="panel">
      <h2 className="panel-title">Signed-in devices</h2>
      {error && <p className="muted small">{error}</p>}
      {data && (
        <>
          <ul className="devices">
            {data.sessions.map((s) => (
              <li key={s.id}>
                <div>
                  <p><strong>{s.device}</strong>{s.current && <span className="tag">This device</span>}</p>
                  <p className="muted small">{s.current ? 'Signed in' : ago(s.lastSeenAt)}{s.ip ? ` · ${s.ip}` : ''} · since {new Date(s.signedInAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</p>
                </div>
                {!s.current && <button type="button" className="btn btn-danger-quiet btn-small" disabled={busy} onClick={() => signOutOne(s)}>Sign out</button>}
              </li>
            ))}
          </ul>
          {data.olderSignIns && <p className="muted small mt-s">This device signed in before devices were listed, so it isn't shown. Devices like it are signed out by the button below.</p>}
          {(others.length > 0 || data.olderSignIns) && (
            <button type="button" className="btn btn-quiet mt" disabled={busy} onClick={signOutOthers}>Sign out all other devices</button>
          )}
          {others.length === 0 && !data.olderSignIns && <p className="muted small mt-s">You're not signed in anywhere else.</p>}
        </>
      )}
    </section>
  );
}
