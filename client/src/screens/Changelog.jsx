// What's new: CHANGELOG.md as served by the server, so it always matches the version that is running.
import { useEffect, useState } from 'react';
import { api, OfflineError } from '../api.js';
import { Md } from '../ui.jsx';
import { fmtDate } from '../util.js';

export function ChangelogScreen({ back }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [shown, setShown] = useState(5);
  useEffect(() => {
    api('GET', '/changelog').then(setData, (e) => setError(e instanceof OfflineError ? "What's new needs an internet connection" : e.message));
  }, []);

  return (
    <div className="screen">
      <header className="screen-head">
        <button type="button" className="back" onClick={back}>Settings</button>
        <h1>What's new</h1>
      </header>
      {error && <p className="notice notice-warn">{error}</p>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data?.versions.slice(0, shown).map((v) => (
        <section key={v.version} className="panel changelog">
          <h2 className="panel-title">
            {v.version === 'Unreleased' ? 'Coming next' : `Version ${v.version}`}
            {v.version === data.current && <>{' '}<span className="tag">This version</span></>}
          </h2>
          {v.date && <p className="muted small">{fmtDate(v.date)}</p>}
          {v.sections.map((s) => (
            <div key={s.title}>
              <h3>{s.title}</h3>
              <ul>{s.items.map((item, i) => <li key={i}><Md text={item} /></li>)}</ul>
            </div>
          ))}
        </section>
      ))}
      {data && data.versions.length > shown && (
        <button type="button" className="btn btn-quiet btn-block" onClick={() => setShown(shown + 5)}>Show earlier versions</button>
      )}
    </div>
  );
}
