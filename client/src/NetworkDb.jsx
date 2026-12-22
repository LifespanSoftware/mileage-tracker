// Site settings → Network database (admins): the app's own PostgreSQL database on the Tavvi.app network, a copy of the
// data to it, and moving the app onto it and back.
import { useState } from 'react';
import { api } from './api.js';
import { errText, useLoad } from './screens/Admin.jsx';

const when = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'never');
const number = (n) => n.toLocaleString('en-GB');
const ASK = {
  copy: "Copy the data to the network database? A backup is taken first. An earlier copy there is replaced, and Mileage Tracker keeps using its own database.",
  'use-network': 'Move Mileage Tracker onto the network database?\n\nA backup is taken, everything is copied across and the app restarts there, in about a minute. From then on the Network Manager backs it up. Its own database stays as it is, and you can move back for 30 days.',
  'use-own': 'Move Mileage Tracker back onto its own database?\n\nEverything on the network database is copied back first, so nothing done since the move is lost, then the app restarts.',
};

export function NetworkDb() {
  const { data: s, error: loadError, reload } = useLoad('/admin/network-database');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  async function run(action) {
    if (ASK[action] && !confirm(ASK[action])) return;
    setBusy(action); setError(''); setDone('');
    try {
      const r = await api('POST', '/admin/network-database', { action });
      if (action.startsWith('use-')) {
        setDone(`Moved ${number(r.rows)} rows in ${r.tables.length} tables. Mileage Tracker is restarting…`);
        // Wait for it to come back, then show it as it is now.
        for (let i = 0; i < 90; i++) {
          await new Promise((wait) => setTimeout(wait, 2000));
          if (i > 1 && await fetch('/api/health').then((x) => x.ok, () => false)) { location.reload(); return; }
        }
        setError("Mileage Tracker hasn't come back after three minutes. Check the server.");
      } else setDone(action === 'copy' ? `Copied ${number(r.rows)} rows in ${r.tables.length} tables. Every table has the same number of rows on both sides.` : 'Settings fetched.');
    } catch (e) { setError(errText(e)); }
    setBusy(''); reload();
  }

  const on = s?.inUse.use === 'network';
  const c = s?.lastCopy;
  return (
    <section className="panel" aria-labelledby="network-db">
      <h2 className="panel-title" id="network-db">Network database {on && <span className="tag">In use</span>}</h2>
      <p className="muted small">Mileage Tracker's own database on your Tavvi.app network, instead of the one on this server. The Network Manager can look at it, and backs it up once the app runs on it.</p>
      {!s && !loadError && <p className="muted">Checking…</p>}
      {loadError && <p className="small warn-text">{loadError}</p>}
      {s && (
        <ul className="small">
          <li>Mileage Tracker runs on <strong>{on ? 'the network database' : 'its own database'}</strong>{s.inUse.since ? `, ${on ? 'moved' : 'moved back'} ${when(s.inUse.since)} by ${s.inUse.by}` : ''}.</li>
          {s.ok && <li>The network database answers: {s.database} on {s.host}, PostgreSQL {s.version}, {s.ms} ms.</li>}
          {!s.ok && <li className="warn-text">{s.configured ? "It can't be reached" : 'Not ready'}: {s.error}</li>}
          {c && <li className={c.ok ? '' : 'warn-text'}>Last copy {when(c.at)}: {c.ok ? `${number(c.rows)} rows in ${c.tables.length} tables, by ${c.by}. Backup first: ${c.backup}.` : `failed, and nothing was kept. ${c.error}`}</li>}
          {on && s.inUse.wayBackOpen && <li>You can move back until {when(s.inUse.wayBackUntil)}. Versions from before 1.2.14 can't be gone back to while the app runs here.</li>}
        </ul>
      )}
      <div role="status">
        {done && <p className="small">{done}</p>}
        {error && <p className="small warn-text">{error}</p>}
      </div>
      {s && (
        <div className="btn-row wrap">
          <button type="button" className="btn btn-quiet" disabled={!!busy} onClick={() => run('refresh')}>{busy === 'refresh' ? 'Fetching…' : 'Fetch settings again'}</button>
          {!on && <button type="button" className="btn btn-quiet" disabled={!!busy || !s.ok} onClick={() => run('copy')}>{busy === 'copy' ? 'Copying…' : 'Copy the data'}</button>}
          {!on && <button type="button" className="btn btn-primary" disabled={!!busy || !s.ok} onClick={() => run('use-network')}>{busy === 'use-network' ? 'Moving…' : 'Use the network database'}</button>}
          {on && s.inUse.wayBackOpen && <button type="button" className="btn btn-quiet" disabled={!!busy} onClick={() => run('use-own')}>{busy === 'use-own' ? 'Moving back…' : 'Use its own database again'}</button>}
        </div>
      )}
    </section>
  );
}
