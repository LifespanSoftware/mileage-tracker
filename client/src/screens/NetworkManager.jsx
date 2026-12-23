// Settings → Network Manager: links to the admin work done there, and the screenshots people sent with a problem report,
// which it can't show. The addresses of the screens this app used to have (#errors, #checklist, ...) show their one link.
import { saveBlob, session } from '../api.js';
import { useToast } from '../ui.jsx';
import { MANAGED, managedUrl } from '../network-manager.js';
import { errText, useLoad } from './Admin.jsx';

export function ManagedLink({ page }) {
  const m = MANAGED[page];
  return (
    <a href={managedUrl(page)} target="_blank" rel="noopener"><span>{m.title} ↗</span><span className="muted">{m.does}</span></a>
  );
}

function Screenshots() {
  const { data, error } = useLoad('/admin/screenshots');
  const toast = useToast();
  async function download(r) {
    try {
      const res = await fetch(`/api/admin/messages/${r.id}/screenshot`, { headers: { Authorization: `Bearer ${session.token}` } });
      if (!res.ok) throw new Error('Could not open the screenshot');
      const type = (res.headers.get('content-type') || '').split('/')[1]?.replace('jpeg', 'jpg') || 'png';
      saveBlob(await res.blob(), `report-${r.id.slice(0, 8)}.${type}`);
    } catch (e) { toast(errText(e), 'error'); }
  }
  if (error) return <p className="notice notice-warn">{error}</p>;
  if (!data?.reports.length) return null;
  return (
    <section className="panel">
      <h2 className="panel-title">Screenshots sent with problem reports</h2>
      <p className="muted small">The reports are in the Network Manager's Messages; their pictures are only here.</p>
      <ul className="plain">
        {data.reports.map((r) => (
          <li key={r.id}>{new Date(r.createdAt).toLocaleDateString('en-GB')} · {r.text}
            <br /><button type="button" className="btn btn-quiet btn-small" onClick={() => download(r)}>Download screenshot</button></li>
        ))}
      </ul>
    </section>
  );
}

/** Every link, or with `only` just that one. */
export function NetworkManagerScreen({ back, only }) {
  return (
    <div className="screen">
      <header className="screen-head">
        <button type="button" className="back" onClick={back}>Settings</button>
        <h1>{only ? MANAGED[only].title : 'Network Manager'}</h1>
      </header>
      <p className="lede">{only ? 'Managed in the Network Manager, for every app in one place.' : 'Admin work done in the Network Manager, for every app in one place.'}</p>
      <section className="panel">
        <nav className="link-list" aria-label="Network Manager">
          {(only ? [only] : Object.keys(MANAGED)).map((page) => <ManagedLink key={page} page={page} />)}
        </nav>
      </section>
      {!only && <Screenshots />}
    </div>
  );
}
