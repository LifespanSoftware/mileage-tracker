// Administration screens: Status (with "Needs attention"), Error log, Scheduled jobs and the release checklist.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api.js';
import { reloadToNewVersion } from '../reload.js';
import { Empty, Md, Segmented, useToast } from '../ui.jsx';
import { plural } from '../util.js';
import { errText, useLoad } from './Admin.jsx';

const when = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const bytes = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
function duration(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d ? `${plural(d, 'day')}, ${plural(h, 'hour')}` : h ? `${plural(h, 'hour')}, ${plural(m, 'minute')}` : plural(m, 'minute');
}
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const LEVEL = { error: 'Problem', warn: 'Check', info: 'To do' };

function Head({ back, title }) {
  return (
    <header className="screen-head">
      <button type="button" className="back" onClick={back}>Settings</button>
      <h1>{title}</h1>
    </header>
  );
}

/** The "Needs attention" list, each item linking to the screen that deals with it. */
export function Attention({ items }) {
  if (!items.length) return <p className="attention-clear" role="status">Nothing needs attention.</p>;
  return (
    <ul className="attention">
      {items.map((a, i) => (
        <li key={i} className={`attention-${a.level}`}>
          <a href={`#${a.page}`}>
            <span className="attention-level">{LEVEL[a.level]}</span>
            <strong>{a.title}</strong>
            {a.detail && <span className="muted small">{a.detail}</span>}
          </a>
        </li>
      ))}
    </ul>
  );
}

// ───────────────────────── Status ─────────────────────────

export function StatusScreen({ back }) {
  const { data, error, reload } = useLoad('/admin/status');
  return (
    <div className="screen">
      <Head back={back} title="Status" />
      {error && <p className="notice notice-warn">{error}</p>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <>
          <section className="panel">
            <div className="panel-title-row">
              <h2 className="panel-title">Needs attention</h2>
              <button type="button" className="btn btn-quiet btn-small" onClick={reload}>Refresh</button>
            </div>
            <Attention items={data.needsAttention} />
          </section>
          <Updates u={data.updates} version={data.version} onChange={reload} />
          <section className="panel">
            <h2 className="panel-title">This installation</h2>
            <dl className="facts">
              <div><dt>Version</dt><dd><a href="#changelog">{data.version}</a></dd></div>
              <div><dt>Running for</dt><dd>{duration(data.uptimeSeconds)} <span className="muted small">since {when(data.startedAt)}</span></dd></div>
              <div><dt>Database</dt><dd>PostgreSQL {data.database.version.split(' ')[0]}, {bytes(data.database.sizeBytes)}</dd></div>
              {data.disk && (
                <div><dt>Disk</dt><dd>{bytes(data.disk.freeBytes)} free of {bytes(data.disk.totalBytes)} <span className="muted small">({data.disk.path})</span></dd></div>
              )}
              <div><dt>Backups</dt><dd>{cap(data.backups.schedule)}, to {data.backups.places.join(' and ')}, keeping {data.backups.keep}</dd></div>
              <div><dt>Password reset email</dt><dd>{data.configured.passwordResetEmail ? 'On' : 'Off (no mail server set)'}</dd></div>
              <div><dt>Server</dt><dd>Node {data.server.node}, {bytes(data.server.memoryBytes)} memory, {data.server.timeZone}</dd></div>
            </dl>
          </section>
          <section className="panel">
            <h2 className="panel-title">Use</h2>
            <dl className="facts">
              <div><dt>People</dt><dd>{data.counts.users} <span className="muted small">({data.counts.canSignIn} can sign in)</span></dd></div>
              <div><dt>Journeys</dt><dd>{data.counts.journeys}</dd></div>
              <div><dt>Fuel purchases</dt><dd>{data.counts.fuelPurchases}</dd></div>
              <div><dt>Receipt photos</dt><dd>{data.counts.receiptPhotos}</dd></div>
            </dl>
          </section>
          <Visitors />
        </>
      )}
    </div>
  );
}

// ───────────────────────── Visitors and page speed ─────────────────────────

const RATING = { good: 'Good', 'needs improvement': 'Could be better', poor: 'Slow' };
const speedOf = (m, show) => (m ? `${show(m.p75)} (${RATING[m.rating].toLowerCase()})` : 'not measured yet');
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

function Visitors() {
  const { data, error } = useLoad('/admin/visitors');
  return (
    <section className="panel">
      <h2 className="panel-title">Visitors and page speed</h2>
      <p className="muted small">The last 28 days, as totals that never say who. Speed is what three visitors in four had, or better.</p>
      {error && <p className="notice notice-warn">{error}</p>}
      {data && !data.pages.length && <p className="muted">Nobody has been counted yet.</p>}
      {data?.pages.length > 0 && (
        <dl className="facts">
          {data.pages.map((p) => (
            <div key={`${p.page}-${p.device}`}>
              <dt>{p.title}, {p.device}</dt>
              <dd>
                {plural(p.visits, 'visit')}{p.fromOutside > 0 && `, ${p.fromOutside} from other sites`}{' '}
                <span className="muted small">
                  Appears in {speedOf(p.lcp, seconds)}, answers a tap in {speedOf(p.inp, (v) => `${v} ms`)}, moves about {speedOf(p.cls, (v) => v)}
                </span>
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

// ───────────────────────── Updates ─────────────────────────

const MODE = { off: "Not checked for", notify: 'You are told, and you update', auto: 'Install by themselves' };

// An update or go-back this browser is following, kept across the reload onto the new version.
const TRACK_KEY = 'mt.update';
function readTrack() {
  try {
    const t = JSON.parse(sessionStorage.getItem(TRACK_KEY) || 'null');
    return t && Date.now() - t.at < 6 * 3600e3 ? t : null;
  } catch { return null; }
}
function writeTrack(t) {
  try { if (t) sessionStorage.setItem(TRACK_KEY, JSON.stringify(t)); else sessionStorage.removeItem(TRACK_KEY); } catch { /* storage unavailable */ }
}
const elapsed = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
};

/** The steps of an update while it runs: what's done, what's happening now, and a bar. */
function UpdateProgress({ u, track, restarting }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const p = u.progress;
  const kind = p?.kind || track?.kind;
  const target = p?.target || track?.target;
  const steps = ['Asked the updater', ...(p?.steps || [])];
  const step = p ? p.step + 1 : 0;
  const current = steps[step] || '';
  const isRestart = restarting || /^Restarting|^Checking it started/.test(current);
  const title = kind === 'undo' ? `That didn't work: going back to ${target || 'the previous version'}`
    : kind === 'goback' ? `Going to version ${target}`
    : `Updating${target ? ` to ${target}` : ''}`;
  const pct = p ? Math.round(((step + (isRestart ? 0.5 : 0.3)) / steps.length) * 100) : 4;
  return (
    <div className="update-progress" role="status" aria-live="polite">
      <p className="update-progress-title">
        <strong>{isRestart && restarting ? 'Restarting…' : title}</strong>
        {track?.at && <span className="muted small num"> {elapsed(Date.now() - track.at)}</span>}
      </p>
      <div className="progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><div style={{ width: `${pct}%` }} /></div>
      {p ? (
        <ol className="update-steps">
          {steps.map((label, i) => (
            <li key={i} className={i < step ? 'is-done' : i === step ? 'is-now' : ''}>
              {label}{i === step ? '…' : ''}
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted small">{u.waiting || !u.state || u.state === 'idle' ? 'Waiting for the updater on the container to start. It answers straight away, or within two minutes on an older updater.' : 'Working…'}</p>
      )}
      {(isRestart || restarting) && <p className="muted small">The app is unavailable for a moment while it restarts. This page reloads itself onto the new version when it's back.</p>}
      {!isRestart && <p className="muted small">You can leave this page; it carries on without it.</p>}
    </div>
  );
}

/** How the update this browser followed went, after it has finished (and the page has reloaded). */
function UpdateResult({ u, track, version, onClose }) {
  const last = u.lastUpdate || {};
  const ok = !!last.ok;
  return (
    <div className={`update-result ${ok ? 'is-ok' : 'is-fail'}`} role="status">
      <p className="update-result-title">
        <span aria-hidden="true">{ok ? '✓' : '✕'}</span>{' '}
        <strong>{ok ? (track.kind === 'goback' ? `Now running version ${version}` : `Updated to version ${version}`) : track.kind === 'goback' ? "Couldn't change version" : "The update didn't work"}</strong>
      </p>
      {!(ok && track.kind !== 'goback') && <p className="small">{last.message || 'See the update log.'}</p>}
      <p className="muted small">
        {[ok && last.from && last.to ? `${last.from} → ${last.to}` : '', track.finishedAt ? `took ${elapsed(track.finishedAt - track.at)}` : ''].filter(Boolean).join(' · ')}
        {ok && track.kind !== 'goback' && <> · <a href="#changelog">What's new</a></>}
      </p>
      {!ok && u.log && <details open><summary>Update log</summary><pre className="stack">{u.log}</pre></details>}
      <div className="btn-row"><button type="button" className="btn btn-quiet btn-small" onClick={onClose}>Close</button></div>
    </div>
  );
}

const CI = {
  passed: ['ok', "GitHub's checks passed"],
  failed: ['bad', "GitHub's checks failed"],
  pending: ['wait', "GitHub's checks are still running"],
  unknown: ['unknown', "GitHub's checks can't be seen"],
};

/** When an automatic update installs: in the window, at a safe moment. What it's waiting for, and the checks now. */
function SafeMoment({ u }) {
  const from = u.window?.from || u.time;
  const until = u.window?.until;
  const app = u.appWaitsFor || [];
  const ci = u.available && u.ci?.state && u.ci.sha === u.latest?.sha ? CI[u.ci.state] : null;
  const wait = u.autoWait?.reasons?.length ? u.autoWait : null;
  return (
    <div className="safe-moment">
      <h3 className="panel-subtitle">Waits for a safe moment</h3>
      <p className="muted small">
        Automatic updates install between {from}{until ? ` and ${until}` : ''}, once nothing is running, nobody has changed anything for 15 minutes, the last backup worked, there's room on the disk and GitHub's checks passed on the new version. Until the window closes it tries again every two minutes.
      </p>
      {wait && (
        <p className="notice small" role="status">
          <strong>Waiting to install {wait.version || 'the new version'}</strong> <span className="muted">(checked {when(wait.at)})</span>
          {wait.reasons.map((r, i) => <span key={i} className="safe-reason">{r}</span>)}
        </p>
      )}
      <ul className="safe-checks small">
        {app.length === 0
          ? <li className="is-ok">Nothing running and nobody changing anything right now</li>
          : app.map((r, i) => <li key={i} className="is-wait">{r}</li>)}
        {ci && <li className={`is-${ci[0]}`}>{ci[1]} on {u.latest.version}{u.ci.state === 'unknown' && u.ci.detail ? `: ${u.ci.detail}` : ''}</li>}
      </ul>
    </div>
  );
}

// When and how updates install. Saved as site settings (UPDATE_*), which the updater reads.
const HOW = [
  ['auto', 'By themselves, at a quiet time', 'Recommended. Only when it is safe: see below.'],
  ['notify', "Tell me, and I'll update", 'New versions show here and on the bell; you press Update.'],
  ['off', "Don't check for new versions", ''],
];
const addHours = (t, h) => { const [hh, mm] = t.split(':').map(Number); return `${String((hh + h) % 24).padStart(2, '0')}:${String(mm).padStart(2, '0')}`; };

function UpdateSettings({ onClose, onSaved }) {
  const toast = useToast();
  const [start, setStart] = useState(null);
  const [v, setV] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api('GET', '/admin/settings').then((d) => {
      const f = Object.fromEntries(d.fields.map((x) => [x.name, x.value || '']));
      const time = f.UPDATE_TIME || '03:30';
      const init = { UPDATE_MODE: f.UPDATE_MODE || 'auto', UPDATE_TIME: time, UPDATE_UNTIL: f.UPDATE_UNTIL || addHours(time, 2), UPDATE_BRANCH: f.UPDATE_BRANCH || 'main' };
      setStart(init); setV(init);
    }).catch((e) => { toast(errText(e), 'error'); onClose(); });
  }, [toast, onClose]);
  if (!v) return <p className="muted small">Loading…</p>;
  const set = (n) => (e) => setV({ ...v, [n]: e.target.value });

  async function save(e) {
    e.preventDefault();
    const values = {};
    for (const n of Object.keys(v)) if (v[n] !== start[n]) values[n] = v[n];
    if (!Object.keys(values).length) { onClose(); return; }
    setBusy(true);
    try {
      await api('PUT', '/admin/settings', { values });
      toast('Saved');
      onSaved();
    } catch (err) { toast(errText(err), 'error'); } finally { setBusy(false); }
  }

  return (
    <form className="update-settings" onSubmit={save} noValidate>
      <fieldset>
        <legend>New versions install</legend>
        {HOW.map(([value, label, hint]) => (
          <label key={value} className="choice">
            <input type="radio" name="update-mode" value={value} checked={v.UPDATE_MODE === value} onChange={set('UPDATE_MODE')} />
            <span>{label}{hint && <span className="muted small"> {hint}</span>}</span>
          </label>
        ))}
      </fieldset>
      {v.UPDATE_MODE === 'auto' && (
        <div className="btn-row wrap">
          <label>Quiet time from <input type="time" value={v.UPDATE_TIME} onChange={set('UPDATE_TIME')} required /></label>
          <label>to <input type="time" value={v.UPDATE_UNTIL} onChange={set('UPDATE_UNTIL')} required /></label>
        </div>
      )}
      {v.UPDATE_MODE === 'auto' && <p className="muted small">In the server's time zone. It can run past midnight, like 23:00 to 01:00.</p>}
      <details>
        <summary>Advanced</summary>
        <label>Branch on GitHub <input value={v.UPDATE_BRANCH} onChange={set('UPDATE_BRANCH')} autoCapitalize="none" spellCheck={false} /></label>
        <p className="muted small">Leave this as main unless you're testing another branch.</p>
      </details>
      <div className="btn-row">
        <button type="submit" className="btn btn-primary btn-small" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" className="btn btn-quiet btn-small" disabled={busy} onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}

// ───── Installs without the updater (Dokploy, Docker Compose, Node): how to update there ─────

const KIND = { dokploy: 'Dokploy', docker: 'Docker Compose', node: 'Node, without Docker' };

function Commands({ lines }) {
  const toast = useToast();
  const text = lines.join('\n');
  return (
    <div className="commands">
      <pre className="stack">{text}</pre>
      <button type="button" className="btn btn-quiet btn-small" onClick={() => navigator.clipboard?.writeText(text).then(() => toast('Copied'), () => toast("Couldn't copy", 'error'))}>Copy</button>
    </div>
  );
}

function HowToUpdate({ kind }) {
  const backup = <li>Take a backup first: Settings, <a href="#backups">Backups</a>, Back up now.</li>;
  const after = <li>Come back here: Running shows the new version. Phones pick it up the next time the app is opened.</li>;
  if (kind === 'dokploy') {
    return (
      <ol className="how-to small">
        {backup}
        <li>In Dokploy, open this project and the Mileage Tracker app (or compose service).</li>
        <li>Press <strong>Deploy</strong>. Dokploy fetches the newest code from GitHub and rebuilds it. The app is away for a minute or two; journeys, fuel, receipts and settings stay as they are.</li>
        {after}
      </ol>
    );
  }
  if (kind === 'docker') {
    return (
      <ol className="how-to small">
        {backup}
        <li>On the server, go to the folder with <code>docker-compose.yml</code> and run:
          <Commands lines={['git pull', 'docker compose up -d --build']} />
          If you use HTTPS through Caddy, add <code>--profile https</code> after <code>compose</code>. The data is kept in Docker volumes, so it stays.
        </li>
        {after}
      </ol>
    );
  }
  return (
    <ol className="how-to small">
      {backup}
      <li>On the server, in the app's folder, run:
        <Commands lines={['git pull', 'cd client && npm ci && npm run build', 'rm -rf ../server/public && cp -r dist ../server/public', 'cd ../server && npm ci']} />
      </li>
      <li>Restart the server the way you started it (for example <code>systemctl restart mileage-tracker</code>, or stop and run <code>npm start</code> again).</li>
      {after}
    </ol>
  );
}

function ManualUpdates({ u, version, onChange }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function check() {
    setBusy(true);
    try { await api('POST', '/admin/updates/check'); onChange(); } catch (e) { toast(errText(e), 'error'); } finally { setBusy(false); }
  }
  const kind = u?.kind || 'docker';
  const latest = u?.latest || {};
  return (
    <section className="panel">
      <div className="panel-title-row">
        <h2 className="panel-title">Updates</h2>
        <button type="button" className="btn btn-quiet btn-small" disabled={busy} onClick={check}>{busy ? 'Checking…' : 'Check now'}</button>
      </div>
      <dl className="facts">
        <div><dt>Running</dt><dd>{version}</dd></div>
        <div>
          <dt>On GitHub</dt>
          <dd>
            {latest.error ? <span className="warn-text">{latest.error}</span> : latest.version || (busy || u?.state === 'checking' ? 'Checking…' : 'Not checked yet')}
            {latest.checkedAt && <span className="muted small"> · checked {when(latest.checkedAt)}</span>}
          </dd>
        </div>
        <div><dt>Installed with</dt><dd>{KIND[kind] || kind}</dd></div>
      </dl>
      {u?.available ? (
        <p className="notice" role="status"><strong>Version {latest.version} is available.</strong> This server can't update itself from here, so update it like this{u.repo ? <> (<a href={`https://github.com/${u.repo}/blob/main/CHANGELOG.md`} target="_blank" rel="noreferrer">what's new</a>)</> : ''}:</p>
      ) : (
        <p className="muted small">{latest.version && !latest.error ? "You're on the newest version. " : ''}When a new version comes out it shows here and on the bell. This server can't update itself from here; update it like this:</p>
      )}
      <HowToUpdate kind={kind} />
      <details>
        <summary>Updates by themselves instead</summary>
        <p className="muted small">On a Proxmox container made with <code>scripts/proxmox/mileage-lxc-from-dokploy.sh</code>, the updater installs new versions by itself at a quiet time, with Update now and Go back to this version on this page. To add it to such a container: <code>mileage-lxc-from-dokploy.sh --add-updater</code>.{kind === 'dokploy' ? ' In Dokploy, Auto Deploy does something similar: every push to the branch deploys by itself.' : ''}</p>
      </details>
    </section>
  );
}

function Updates({ u: loaded, version, onChange }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState(loaded);
  const [track, setTrackState] = useState(readTrack);
  const [restarting, setRestarting] = useState(false);
  const [editing, setEditing] = useState(false);
  const closeEditing = useCallback(() => setEditing(false), []);
  useEffect(() => { setLive(loaded); }, [loaded]);
  const setTrack = useCallback((t) => { writeTrack(t); setTrackState(t); }, []);
  const u = live;
  const working = !!u?.present && (u.state === 'checking' || u.state === 'installing' || !!u.waiting);
  const following = !!track && !track.done;
  // Once a check (or anything else) finishes, the rest of the Status page catches up.
  const wasWorking = useRef(working);
  useEffect(() => {
    if (wasWorking.current && !working && !following) onChange();
    wasWorking.current = working;
  }, [working, following, onChange]);

  // While something is happening, ask every two and a half seconds. While the app restarts it doesn't answer.
  useEffect(() => {
    if (!working && !following && !restarting) return undefined;
    let stop = false;
    const t = setInterval(async () => {
      try {
        const s = await api('GET', '/admin/updates');
        if (!stop) { setRestarting(false); setLive(s); }
      } catch (e) {
        if (!stop && !(e instanceof ApiError && [401, 403].includes(e.status))) setRestarting(true);
      }
    }, 2500);
    return () => { stop = true; clearInterval(t); };
  }, [working, following, restarting]);

  // Follow an update or go-back to its end, then reload onto the version now running.
  useEffect(() => {
    if (!u?.present) return;
    if (u.state === 'installing' && !following) {
      // Started elsewhere (another admin, Claude, the night-time automatic update): follow it too.
      setTrack({ kind: u.progress?.kind || 'update', target: u.progress?.target || '', lastAt: u.lastUpdate?.at || '', at: Date.now(), seen: true });
      return;
    }
    if (!following) return;
    if (working || restarting) {
      if (!track.seen) setTrack({ ...track, seen: true });
      return;
    }
    if (u.state === 'idle' && (track.seen || (u.lastUpdate?.at || '') !== track.lastAt)) {
      const done = { ...track, done: true, finishedAt: Date.now() };
      setTrack(done);
      api('GET', '/health').then((h) => {
        if (h?.version && h.version !== __APP_VERSION__) reloadToNewVersion();
        else onChange();
      }).catch(() => onChange());
    }
  }, [u, working, restarting, following, track, setTrack, onChange]);

  // The update bar's Update now arrives as #status?install=1: ask to install once, then drop it from the address.
  const askedInstall = useRef(false);
  useEffect(() => {
    if (askedInstall.current || !/[?&]install=1\b/.test(location.hash)) return;
    if (!u?.present || u.state === 'installing' || following) return;
    askedInstall.current = true;
    history.replaceState(null, '', '#status');
    if (u.available) setTimeout(() => install(), 0);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  if (!u?.present) return <ManualUpdates u={u} version={version} onChange={onChange} />;

  async function ask(action, body, follow) {
    setBusy(true);
    try {
      await api('POST', `/admin/updates/${action}`, body);
      if (follow) setTrack({ ...follow, lastAt: u.lastUpdate?.at || '', at: Date.now(), seen: false });
      else toast('Checking. The result shows here in a moment.');
      setLive({ ...u, waiting: { since: new Date().toISOString(), stale: false } });
    } catch (e) { toast(errText(e), 'error'); } finally { setBusy(false); }
  }
  function install() {
    const ciFailed = u.ci?.state === 'failed' && u.ci.sha === u.latest?.sha ? "GitHub's checks FAILED on this version. " : '';
    if (!confirm(`${ciFailed}Update to version ${u.latest.version}? A backup of the database is taken first. The app restarts, which takes a few minutes, and goes back to ${version} by itself if the new version doesn't start.`)) return;
    ask('install', null, { kind: 'update', target: u.latest.version });
  }
  function goTo(v, newer) {
    const what = newer ? `Switch to version ${v.version}?` : `Go back to version ${v.version}?`;
    if (!confirm(`${what} Only the app changes: journeys, fuel, receipts and settings stay as they are, and a backup of the database is taken first. The app restarts, which takes about a minute.${v.sha && v.sha === u.latest?.sha ? '' : ' Automatic updates are then held until you resume them here.'}`)) return;
    ask('goback', { tag: v.tag }, { kind: 'goback', target: v.version });
  }

  async function resume() {
    setBusy(true);
    try {
      await api('POST', '/admin/updates/resume');
      setLive({ ...u, hold: null, held: false, canResume: false, waiting: { since: new Date().toISOString(), stale: false } });
      toast('Automatic updates are on again.');
    } catch (e) { toast(errText(e), 'error'); } finally { setBusy(false); }
  }

  const showProgress = (u.state === 'installing' || (following && (u.waiting || restarting || track.seen === false)));
  const versions = u.versions || [];
  const currentAt = versions.findIndex((v) => v.current);
  return (
    <section className="panel">
      <div className="panel-title-row">
        <h2 className="panel-title">Updates</h2>
        <button type="button" className="btn btn-quiet btn-small" disabled={busy || working || following} onClick={() => ask('check')}>Check now</button>
      </div>
      {u.updaterQuiet && !following && <p className="notice notice-warn">The updater on the container hasn't answered for a while. On the container: <code>systemctl status mileage-update.timer</code></p>}
      {showProgress && <UpdateProgress u={u} track={track} restarting={restarting} />}
      {!showProgress && u.state === 'checking' && <p className="notice" role="status">Checking GitHub…</p>}
      {!showProgress && !following && u.waiting && u.state !== 'checking' && <p className="notice" role="status">Waiting for the updater to pick this up…</p>}
      {track?.done && !working && <UpdateResult u={u} track={track} version={version} onClose={() => setTrack(null)} />}
      <dl className="facts">
        <div><dt>Running</dt><dd>{version}</dd></div>
        <div>
          <dt>On GitHub</dt>
          <dd>
            {u.latest?.error ? <span className="warn-text">{u.latest.error}</span> : u.latest?.version || 'Not checked yet'}
            {u.latest?.checkedAt && <span className="muted small"> · checked {when(u.latest.checkedAt)}</span>}
          </dd>
        </div>
        <div>
          <dt>New versions</dt>
          <dd>
            {MODE[u.mode] || u.mode}{u.mode === 'auto' ? `, ${u.window?.until ? `${u.window.from || u.time} to ${u.window.until}` : `from ${u.time}`}` : ''}
            {!editing && <> · <button type="button" className="link-button" onClick={() => setEditing(true)}>Change</button></>}
          </dd>
        </div>
        <div>
          <dt>GitHub access</dt>
          <dd>
            {u.auth === 'deploy-key' ? 'Deploy key (read-only)' : u.auth === 'token' || (!u.auth && u.token) ? 'Token' : 'None (public repository)'}
            {u.auth !== 'deploy-key' && (u.token || u.latest?.error) && <span className="muted small"> · for a private repository, use a deploy key: on the container run <code>mileage-update deploy-key</code></span>}
          </dd>
        </div>
        {u.lastUpdate?.at && !track?.done && (
          <div><dt>Last update</dt><dd className={u.lastUpdate.ok ? '' : 'warn-text'}>{u.lastUpdate.message} <span className="muted small">({when(u.lastUpdate.at)}{u.lastUpdate.by ? `, ${u.lastUpdate.by}` : ''})</span></dd></div>
        )}
      </dl>
      {editing && <UpdateSettings onClose={closeEditing} onSaved={() => { setEditing(false); onChange(); }} />}
      {u.mode === 'auto' && <SafeMoment u={u} />}
      {u.hold ? (
        <div className="notice notice-warn update-hold" role="status">
          <p className="small">Automatic updates are held: {u.hold.by ? `${u.hold.by} went` : 'you went'} back {u.hold.from ? `from ${u.hold.from} ` : ''}to {u.hold.to} {when(u.hold.at)}. New versions won't install by themselves until you resume them{u.available ? `, but you can still install ${u.latest.version} by hand` : ''}.</p>
          {u.canResume && <button type="button" className="btn btn-small" disabled={busy || working || following} onClick={resume}>Resume automatic updates</button>}
        </div>
      ) : u.held && u.available && <p className="notice small">Automatic updates are leaving version {u.latest.version} alone because you went back from it. They start again when a newer version comes out, or install it now below.</p>}
      {u.available && !working && !following && (
        <div className="btn-row"><button type="button" className="btn btn-primary" disabled={busy} onClick={install}>Update to {u.latest.version}</button></div>
      )}
      <h3 className="panel-subtitle">Versions kept on this server</h3>
      {versions.length === 0 ? (
        <p className="muted small">From the next update on, the last few versions are kept here, so you can go back to one if a new version causes trouble.</p>
      ) : (
        <>
          <p className="muted small">Going back changes the app only: journeys, fuel, receipts and settings stay as they are. A backup of the database is taken first.</p>
          <ul className="kept-versions">
            {versions.map((v, i) => (
              <li key={v.tag} className={v.current ? 'is-current' : ''}>
                <div>
                  <strong className="num">{v.version}</strong>
                  {v.sha && <span className="muted small num"> {v.sha.slice(0, 7)}</span>}
                  <span className="muted small kept-when">{v.installedAt ? `Installed ${when(v.installedAt)}` : 'Running before versions were kept'}</span>
                </div>
                {v.current ? <span className="tag">Running</span> : v.readsDatabase === false ? (
                  <span className="muted small" title="A newer version changed the database, and this one can't read it.">Can't read the database now</span>
                ) : (
                  <button type="button" className="btn btn-quiet btn-small" disabled={busy || working || following} onClick={() => goTo(v, currentAt >= 0 && i < currentAt)}>
                    {currentAt >= 0 && i < currentAt ? 'Switch to this version' : 'Go back to this version'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {u.deployKey && (
        <details>
          <summary>Deploy key</summary>
          <p className="muted small">If GitHub refuses it, add it to the repository: Settings, Deploy keys, Add deploy key, with "Allow write access" left off.</p>
          <pre className="stack">{u.deployKey}</pre>
        </details>
      )}
      {u.log && !(track?.done && !u.lastUpdate?.ok) && <details><summary>Update log</summary><pre className="stack">{u.log}</pre></details>}
    </section>
  );
}

// ───────────────────────── Error log ─────────────────────────

const SOURCE = { server: 'Server', app: 'In the app', job: 'Background job' };

export function ErrorLogScreen({ back }) {
  const [show, setShow] = useState('open');
  const { data, error, reload } = useLoad(show === 'open' ? '/admin/errors' : '/admin/errors?resolved=1');
  const toast = useToast();
  const [busy, setBusy] = useState(null);

  async function act(e, action) {
    setBusy(e.id);
    try {
      await api('POST', `/admin/errors/${e.id}/${action}`);
      toast(action === 'resolve' ? 'Resolved. It comes back if it happens again.' : 'Moved back to open');
      reload();
    } catch (err) { toast(errText(err), 'error'); } finally { setBusy(null); }
  }

  return (
    <div className="screen">
      <Head back={back} title="Error log" />
      <p className="lede">Problems on the server, in background jobs and in the app on people's devices. Repeats are counted on one entry.</p>
      <Segmented label="Show" value={show} onChange={setShow} options={[
        { value: 'open', label: data ? `Open (${data.counts.open})` : 'Open' },
        { value: 'resolved', label: data ? `Resolved (${data.counts.resolved})` : 'Resolved' },
      ]} />
      {error && <p className="notice notice-warn mt">{error}</p>}
      {data && data.errors.length === 0 && (
        <Empty title={show === 'open' ? 'No open errors' : 'Nothing resolved yet'}>
          <p>{show === 'open' ? 'Nothing has gone wrong that still needs looking at.' : 'Errors you resolve are kept here until they are 90 days old.'}</p>
        </Empty>
      )}
      {data && data.errors.length > 0 && (
        <ul className="errors mt">
          {data.errors.map((e) => (
            <li key={e.id}>
              <div className="error-head">
                <span className="tag">{SOURCE[e.source] || e.source}</span>
                <span className="num muted small">{plural(e.count, 'time')}</span>
              </div>
              <p className="error-message">{e.message}</p>
              <p className="muted small">
                Last seen {when(e.lastAt)}{e.count > 1 ? `, first ${when(e.firstAt)}` : ''}
                {e.resolvedAt ? `. Resolved ${when(e.resolvedAt)}` : ''}
              </p>
              <details>
                <summary>Details</summary>
                {Object.keys(e.context || {}).length > 0 && (
                  <dl className="facts small">
                    {Object.entries(e.context).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{typeof v === 'string' ? v : JSON.stringify(v)}</dd></div>)}
                  </dl>
                )}
                {e.stack ? <pre className="stack">{e.stack}</pre> : <p className="muted small">No stack trace.</p>}
              </details>
              <div className="btn-row">
                {e.resolvedAt
                  ? <button type="button" className="btn btn-quiet btn-small" disabled={busy === e.id} onClick={() => act(e, 'reopen')}>Reopen</button>
                  : <button type="button" className="btn btn-primary btn-small" disabled={busy === e.id} onClick={() => act(e, 'resolve')}>Resolve</button>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ───────────────────────── Scheduled jobs ─────────────────────────

const TRIGGER = (t) => (t === 'schedule' ? 'on schedule' : t === 'start' ? 'when the server started' : `by ${t}`);

export function JobsScreen({ back }) {
  const { data, error, reload } = useLoad('/admin/jobs');
  const toast = useToast();
  const [busy, setBusy] = useState(null);

  async function runNow(job) {
    setBusy(job.id);
    try {
      const { run } = await api('POST', `/admin/jobs/${job.id}/run`);
      toast(run.status === 'ok' ? `${job.name}: ${run.result || 'done'}` : `${job.name} failed: ${run.result}`, run.status === 'ok' ? 'ok' : 'error');
    } catch (e) { toast(errText(e), 'error'); } finally { setBusy(null); reload(); }
  }

  return (
    <div className="screen">
      <Head back={back} title="Scheduled jobs" />
      <p className="lede">What the server does on its own, when it last ran and how it went.</p>
      {error && <p className="notice notice-warn">{error}</p>}
      {data?.jobs.map((job) => (
        <section key={job.id} className="panel job">
          <div className="panel-title-row">
            <h2 className="panel-title">{job.name}</h2>
            <button type="button" className="btn btn-quiet btn-small" disabled={!!busy || job.running} onClick={() => runNow(job)}>
              {busy === job.id || job.running ? 'Running…' : 'Run now'}
            </button>
          </div>
          <p className="muted small">{job.describe}</p>
          <dl className="facts">
            <div><dt>Schedule</dt><dd>{cap(job.schedule)}</dd></div>
            <div><dt>Next run</dt><dd>{job.nextRunAt ? when(job.nextRunAt) : 'Not scheduled'}</dd></div>
            <div>
              <dt>Last run</dt>
              <dd>
                {job.lastRun ? (
                  <>
                    <span className={job.lastRun.status === 'failed' ? 'warn-text' : ''}>{job.lastRun.status === 'ok' ? 'Done' : job.lastRun.status === 'failed' ? 'Failed' : 'Running'}</span>
                    {' '}{when(job.lastRun.startedAt)} {TRIGGER(job.lastRun.trigger)}
                    {job.lastRun.result && <span className="muted small job-result">{job.lastRun.result}</span>}
                  </>
                ) : 'Not yet'}
              </dd>
            </div>
          </dl>
          {job.recentRuns.length > 1 && (
            <details>
              <summary>Earlier runs</summary>
              <ul className="runs small">
                {job.recentRuns.slice(1).map((r) => (
                  <li key={r.id}>
                    <span className={r.status === 'failed' ? 'warn-text' : ''}>{r.status === 'ok' ? 'Done' : r.status === 'failed' ? 'Failed' : 'Running'}</span>
                    {' '}{when(r.startedAt)} {TRIGGER(r.trigger)}{r.result ? `: ${r.result}` : ''}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      ))}
    </div>
  );
}

// ───────────────────────── Release checklist ─────────────────────────

function ChecklistLine({ version, line, onSaved }) {
  const toast = useToast();
  const [note, setNote] = useState(line.person?.note || '');
  const [busy, setBusy] = useState(false);

  async function mark(result) {
    setBusy(true);
    try {
      await api('PUT', '/admin/checklist', { version, key: line.key, result, note });
      onSaved();
    } catch (e) { toast(errText(e), 'error'); } finally { setBusy(false); }
  }
  // Pressing the mark that's already set clears it.
  const toggle = (result) => mark(line.person?.result === result ? null : result);

  return (
    <li className={`check-line ${line.person ? `is-${line.person.result}` : ''}`}>
      <p><Md text={line.text} /></p>
      {/* The form lets Ctrl+S (or Enter in the note) save the note with the current mark. */}
      <form className="check-actions" onSubmit={(e) => { e.preventDefault(); if (line.person) mark(line.person.result); else toast('Choose Pass or Fail first'); }}>
        <button type="button" className={`btn btn-small ${line.person?.result === 'pass' ? 'btn-primary' : 'btn-quiet'}`} aria-pressed={line.person?.result === 'pass'} disabled={busy} onClick={() => toggle('pass')}>Pass</button>
        <button type="button" className={`btn btn-small ${line.person?.result === 'fail' ? 'btn-danger' : 'btn-quiet'}`} aria-pressed={line.person?.result === 'fail'} disabled={busy} onClick={() => toggle('fail')}>Fail</button>
        <input aria-label="Note" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
        <button type="submit" className="visually-hidden" tabIndex={-1} disabled={busy}>Save note</button>
      </form>
      {line.person && <p className="muted small">{line.person.result === 'pass' ? 'Passed' : 'Failed'} by {line.person.by}, {when(line.person.at)}</p>}
      {line.claude && (
        <p className="muted small claude-check">
          Claude checked: <strong>{line.claude.result === 'pass' ? 'pass' : 'fail'}</strong>, {when(line.claude.at)}{line.claude.note ? `. ${line.claude.note}` : ''}
        </p>
      )}
    </li>
  );
}

function ChecklistVersion({ v, current, onSaved }) {
  const done = v.lines.filter((l) => l.person).length;
  const failed = v.lines.filter((l) => l.person?.result === 'fail').length;
  const body = (
    <ul className="checklist">
      {v.lines.map((l) => <ChecklistLine key={l.key} version={v.version} line={l} onSaved={onSaved} />)}
    </ul>
  );
  const summary = `${done} of ${v.lines.length} checked${failed ? `, ${failed} failed` : ''}`;
  if (current) {
    return (
      <section className="panel">
        <h2 className="panel-title">Version {v.version} <span className="tag">This version</span></h2>
        <p className="muted small">{summary}</p>
        {body}
      </section>
    );
  }
  return (
    <details className="panel">
      <summary><strong>Version {v.version}</strong> <span className="muted small">{v.date} · {summary}</span></summary>
      {body}
    </details>
  );
}

export function ChecklistScreen({ back }) {
  const { data, error, reload } = useLoad('/admin/checklist');
  return (
    <div className="screen">
      <Head back={back} title="Release checklist" />
      <p className="lede">Things to try after each release, from the "Try it" lines in the changelog. Mark each one Pass or Fail; press it again to clear it.</p>
      {error && <p className="notice notice-warn">{error}</p>}
      {data && data.versions.length === 0 && <Empty title="Nothing to try yet"><p>No release has "Try it" lines in its changelog.</p></Empty>}
      {data?.versions.map((v) => <ChecklistVersion key={v.version} v={v} current={v.version === data.current} onSaved={reload} />)}
    </div>
  );
}
