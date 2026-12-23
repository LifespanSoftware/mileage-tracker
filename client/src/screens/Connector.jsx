// Settings → Claude connector: how to connect, what Claude may do, and what is connected.
import { useCallback, useEffect, useState } from 'react';
import { api, OfflineError } from '../api.js';
import { useToast } from '../ui.jsx';
import { ManagedLink } from './NetworkManager.jsx';

const errText = (e) => (e instanceof OfflineError ? 'This needs an internet connection' : e.message);
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'never');
export function ConnectorScreen({ back }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setData(await api('GET', '/connector')); setError(null); } catch (e) { setError(errText(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  /** Run one admin action, say how it went, and refresh. */
  async function act(fn, done) {
    setBusy(true);
    try {
      const res = await fn();
      const message = typeof done === 'function' ? done(res) : done;
      if (message) toast(message.text ?? message, message.kind);
    } catch (e) { toast(errText(e), 'error'); } finally { setBusy(false); load(); }
  }

  const url = data && (data.url.startsWith('http') ? data.url : `${location.origin}${data.url}`);
  return (
    <div className="screen">
      <header className="screen-head">
        <button type="button" className="back" onClick={back}>Settings</button>
        <h1>Claude connector</h1>
      </header>
      <p className="lede">Lets Claude look at this app's status and errors, suggest improvements, and ask for changes that you approve in the Network Manager.</p>
      {error && <p className="notice notice-warn">{error}</p>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <>
          <section className="panel">
            <h2 className="panel-title">Connect</h2>
            <p className="muted small">In Claude, add a custom connector with this address. Claude opens a Mileage Tracker sign-in page; sign in as an administrator to connect. There is no token to copy.</p>
            <p className="secret num" data-testid="connector-url">{url}</p>
            <button type="button" className="btn btn-quiet" onClick={() => navigator.clipboard.writeText(url).then(() => toast('Address copied'), () => toast("Couldn't copy. Select the address instead.", 'error'))}>Copy address</button>
          </section>

          <section className="panel">
            <h2 className="panel-title">What Claude may do</h2>
            <p className="muted small">Connected, Claude can always read the status, errors, activity log, backups and list of users. It never sees journeys, fuel or receipts.</p>
            <label className="check">
              <input type="checkbox" checked={data.allowChanges} disabled={busy}
                onChange={(e) => act(() => api('PUT', '/connector/settings', { allowChanges: e.target.checked }), null)} />
              <span>Let Claude suggest and request changes</span>
            </label>
            <p className="muted small">A requested change does nothing until an administrator approves it in the Network Manager.</p>
          </section>

          <section className="panel">
            <h2 className="panel-title">What Claude asked for</h2>
            <nav className="link-list"><ManagedLink page="work" /></nav>
          </section>

          <section className="list-section">
            <div className="list-head"><h2>Connected</h2></div>
            {data.connections.length === 0 && <p className="muted pad">Claude isn't connected.</p>}
            <ul className="activity">
              {data.connections.map((c) => (
                <li key={c.id}>
                  <span><strong>{c.name}</strong></span>
                  <span className="muted small">Connected by {c.connectedBy} on {when(c.connectedAt)}. Last used {when(c.lastUsedAt)}.</span>
                  <div className="btn-row wrap">
                    <button type="button" className="btn btn-danger-quiet btn-small" disabled={busy}
                      onClick={() => { if (confirm(`Disconnect ${c.name}? It will have to sign in again to reconnect.`)) act(() => api('DELETE', `/connector/connections/${c.id}`), 'Disconnected'); }}>Disconnect</button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
