// Settings → Site settings (admins): the site address, email with a test, where backups go with an S3 test,
// and maintenance mode. Values saved here win over the server's environment variables; passwords and keys
// are stored encrypted and never shown again.
import { useState } from 'react';
import { api } from '../api.js';
import { Field, useToast } from '../ui.jsx';
import { errText, useLoad } from './Admin.jsx';
import { CURRENCIES, setCurrency } from '../currency.js';

const FIELD = {
  APP_URL: { label: 'Site address', hint: 'The address people open, e.g. https://mileage.example.com. Used in emails and by the Claude connector.', type: 'url' },
  SMTP_HOST: { label: 'Mail server', hint: 'e.g. smtp.example.com' },
  SMTP_PORT: { label: 'Port', hint: 'Usually 587, or 465', inputMode: 'numeric' },
  SMTP_SECURE: { label: 'Encryption', choices: [['', 'Automatic (by port)'], ['true', 'TLS from the start (port 465)'], ['false', 'STARTTLS (port 587)']] },
  SMTP_USER: { label: 'User name' },
  SMTP_PASS: { label: 'Password' },
  SMTP_FROM: { label: 'From', hint: 'e.g. Mileage Tracker <mileage@example.com>' },
  SIGNUP_MODE: { label: 'Who can sign up', hint: 'Closed: nobody new. Invite only: you add people (the default). Open with approval: anyone can ask, you approve them. Open: anyone who confirms their email address. Needs email set up', choices: [['', 'Invite only (default)'], ['closed', 'Closed'], ['invite', 'Invite only'], ['approval', 'Open with approval'], ['open', 'Open']] },
  DKIM_SELECTOR: { label: 'DKIM selector', hint: "Only if your mail provider's DKIM selector isn't a common one like default, s1 or selector1" },
  CURRENCY: { label: 'Currency', hint: 'Used for every amount, rate, report and export. Existing amounts are not converted: change it only to match the money already entered', choices: Object.entries(CURRENCIES).map(([c, i]) => [c, `${i.name} (${c})`]) },
  ALERT_EMAIL: { label: 'Send alerts to', hint: 'Email addresses for alerts (new errors, a failed or overdue backup, a full disk, updates), separated by commas. Leave empty for the bell only' },
  BACKUP_TARGET: {
    label: 'Back up to',
    choices: [['', 'Default'], ['local', 'Server folder'], ['s3', 'S3 bucket'], ['smb', 'SMB share'], ['both', 'Server folder and S3 bucket'],
      ['local,smb', 'Server folder and SMB share'], ['s3,smb', 'S3 bucket and SMB share'], ['local,s3,smb', 'All three']],
  },
  KNOWLEDGE_BANK_URL: { label: 'Address', hint: "The bank's own address, like https://bank.example.com", type: 'url' },
  KNOWLEDGE_BANK_KEY: { label: 'Hub key', hint: "From the bank's admin page: Apps, Issue hub key" },
  TAVVI_APP_KEY: { label: 'App key', hint: 'From the Network Manager: Apps, Mileage Tracker, App key. One key for sign-in, the hub, memory, AI and pictures' },
  SIGN_IN_MODE: { label: 'How people sign in', hint: 'Both is a good way to start. With Tavvi.app only, administrators can still use a password at your site address followed by /#local', choices: [['', 'Password here (default)'], ['both', 'Both'], ['tavvi', 'Tavvi.app only']] },
  TAVVI_ADMIN_TWO_STEP: { label: 'Administrators need two-step sign-in at Tavvi.app', choices: [['', 'Yes (default)'], ['true', 'Yes'], ['false', 'No']] },
  TAVVI_CLIENT_ID: { label: 'Name in the Network Manager', hint: 'Only if it is not mileage' },
  TAVVI_API_URL: { label: 'Address', hint: 'Only if it is not https://api.tavvi.app', type: 'url' },
  SMB_SHARE: { label: 'Share', hint: 'Like //nas.local/backups or //192.168.1.20/backups' },
  SMB_FOLDER: { label: 'Folder on the share', hint: 'Default mileage-tracker. Made if it is not there' },
  SMB_USER: { label: 'User name', hint: 'Leave empty to connect as a guest' },
  SMB_PASSWORD: { label: 'Password' },
  SMB_DOMAIN: { label: 'Domain or workgroup', hint: 'Usually empty' },
  BACKUP_TIME: { label: 'Daily backup time', hint: 'Like 02:00, in the server\'s time zone, or off' },
  S3_BUCKET: { label: 'Bucket' },
  S3_REGION: { label: 'Region', hint: 'e.g. eu-west-2' },
  S3_ENDPOINT: { label: 'Endpoint', hint: 'Only for Backblaze B2, Cloudflare R2, MinIO and others. Leave empty for Amazon S3.', type: 'url' },
  S3_PREFIX: { label: 'Folder in the bucket', hint: 'Default mileage-tracker/. The / at the end is added if you leave it off' },
  S3_FORCE_PATH_STYLE: { label: 'Address style', choices: [['', 'Default'], ['false', 'Virtual-hosted (Amazon S3)'], ['true', 'Path style (MinIO and some others)']] },
  S3_SSE: { label: 'Server-side encryption', choices: [['', 'None'], ['AES256', 'AES256'], ['aws:kms', 'aws:kms']] },
  AWS_ACCESS_KEY_ID: { label: 'Access key ID' },
  AWS_SECRET_ACCESS_KEY: { label: 'Secret access key' },
};

const SOURCE = { app: 'Saved here', environment: 'From the server\'s environment', unreadable: "Saved, but can't be read: enter it again" };

/** Ask the bank whether the address and hub key work, and what AI this app may use. */
function TestKnowledgeBank({ configured }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  async function test() {
    setBusy(true);
    setResult(null);
    try {
      const r = await api('POST', '/admin/settings/test-knowledge-bank');
      setResult({ ok: true, text: `Connected${r.app?.name ? ` as ${r.app.name}` : ''}. ${r.anthropic ? 'Claude is available, so receipts can be read with AI.' : r.ai ? `AI providers ready: ${r.providers.join(', ') || 'none'}. Claude isn't one of them, so receipts can't be read with AI yet.` : 'AI is switched off for this app in the bank.'}` });
    } catch (e) {
      setResult({ ok: false, text: errText(e) });
      toast(errText(e), 'error');
    } finally { setBusy(false); }
  }
  return (
    <>
      <button type="button" className="btn btn-quiet" disabled={busy || !configured} onClick={test}>{busy ? 'Testing…' : 'Test the Knowledge Bank'}</button>
      {result && <p className={`small ${result.ok ? '' : 'warn-text'}`} role="status">{result.text}</p>}
    </>
  );
}

/** Ask Tavvi.app whether the key and the sign-in work, what is switched on, and which addresses to enter there. */
function TestTavvi({ configured }) {
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState(null);
  async function test() {
    setBusy(true);
    try { setR(await api('POST', '/admin/settings/test-tavvi')); } catch (e) { setR({ ok: false, error: errText(e) }); } finally { setBusy(false); }
  }
  return (
    <>
      <button type="button" className="btn btn-quiet" disabled={busy || !configured} onClick={test}>{busy ? 'Testing…' : 'Test Tavvi.app'}</button>
      <div role="status">
        {r && !r.ok && <p className="small warn-text">{r.error}</p>}
        {r?.ok && (
          <ul className="small">
            <li>Connected as {r.name}. {r.features.length ? `Switched on: ${r.features.join(', ')}.` : 'Nothing is switched on for it yet.'}</li>
            {r.off.length > 0 && <li>Not switched on in the Network Manager, so not used: {r.off.join(', ')}.</li>}
            {!r.clientIdMatches && <li className="warn-text">The key belongs to "{r.app}". Put that under Name in the Network Manager.</li>}
            <li className={r.signIn.ok ? '' : 'warn-text'}>Sign-in: {r.signIn.ok ? 'working.' : r.signIn.message}</li>
            {r.addresses && <li>Addresses to enter in the Network Manager: callback <code>{r.addresses.callback}</code>, sign-out <code>{r.addresses.logout}</code>, events <code>{r.addresses.events}</code></li>}
          </ul>
        )}
      </div>
    </>
  );
}

/** One section of settings, saved together. */
function SettingsForm({ title, intro, names, data, onSaved, children }) {
  const toast = useToast();
  const byName = Object.fromEntries(data.fields.map((f) => [f.name, f]));
  const [values, setValues] = useState(() => Object.fromEntries(names.map((n) => [n, byName[n].secret ? '' : byName[n].value])));
  const [busy, setBusy] = useState(false);
  const set = (n) => (e) => setValues({ ...values, [n]: e.target.value });

  async function save(e, clear) {
    e?.preventDefault();
    const out = {};
    for (const n of names) {
      const f = byName[n];
      if (clear === n) out[n] = null;
      else if (f.secret) { if (values[n]) out[n] = values[n]; }
      else if (values[n] !== f.value) out[n] = values[n] === '' ? null : values[n];
    }
    if (!Object.keys(out).length) return toast('Nothing has changed');
    setBusy(true);
    try {
      const r = await api('PUT', '/admin/settings', { values: out });
      toast(r.changed.length ? 'Saved' : 'Nothing has changed');
      onSaved();
    } catch (err) { toast(errText(err), 'error'); } finally { setBusy(false); }
  }

  return (
    <form className="panel" onSubmit={save} noValidate>
      <h2 className="panel-title">{title}</h2>
      {intro && <p className="muted small">{intro}</p>}
      <div className="settings-grid">
        {names.map((n) => {
          const f = byName[n];
          const meta = FIELD[n];
          const source = f.source ? SOURCE[f.source] : null;
          const hint = [meta.hint, source].filter(Boolean).map((t) => t.replace(/\.$/, '')).join('. ');
          return (
            <Field key={n} label={meta.label} hint={hint || null}>
              {(id) => (
                <div className="setting-input">
                  {meta.choices ? (
                    <select id={id} value={values[n]} onChange={set(n)}>
                      {meta.choices.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  ) : (
                    <input id={id} type={f.secret ? 'password' : meta.type || 'text'} inputMode={meta.inputMode} value={values[n]} onChange={set(n)}
                      autoComplete={f.secret ? 'new-password' : 'off'} autoCapitalize="none" spellCheck={false}
                      placeholder={f.secret && f.set ? 'Saved. Type a new one to replace it' : ''} />
                  )}
                  {f.source === 'app' && (
                    <button type="button" className="btn btn-quiet btn-small" disabled={busy} title="Remove the value saved here; the server's environment variable (if any) is used instead"
                      onClick={() => save(null, n)}>Clear</button>
                  )}
                </div>
              )}
            </Field>
          );
        })}
      </div>
      <div className="btn-row wrap">
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : `Save ${title.toLowerCase()}`}</button>
        {children}
      </div>
    </form>
  );
}

function TestEmail({ me, configured }) {
  const toast = useToast();
  const [to, setTo] = useState(/@/.test(me.username) ? me.username : '');
  const [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true);
    try { toast((await api('POST', '/admin/settings/test-email', { to })).message); } catch (e) { toast(errText(e), 'error'); } finally { setBusy(false); }
  }
  return (
    <div className="test-row">
      <input aria-label="Send a test email to" type="email" placeholder="Send a test to…" value={to} onChange={(e) => setTo(e.target.value)} />
      <button type="button" className="btn btn-quiet" disabled={busy || !configured || !to} onClick={send}>{busy ? 'Sending…' : 'Send test email'}</button>
    </div>
  );
}

/** Looks up SPF, DKIM and DMARC for the From address and says what is missing. They are DNS records, so they are published where the domain is managed. */
function EmailAuth({ configured }) {
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  async function check() {
    setBusy(true);
    try { setRes(await api('GET', '/admin/email-auth')); } catch (e) { toast(errText(e), 'error'); } finally { setBusy(false); }
  }
  return (
    <>
      <button type="button" className="btn btn-quiet" disabled={busy || !configured} onClick={check}>{busy ? 'Checking…' : 'Check SPF, DKIM and DMARC'}</button>
      {res?.note && <p className="small" role="status">{res.note}</p>}
      {res && !res.note && (
        <ul className="small" role="status">
          {res.checks.map((c) => <li key={c.name}><strong>{c.ok ? '✓' : '✗'} {c.name}</strong>: {c.detail}</li>)}
        </ul>
      )}
    </>
  );
}

function TestS3({ configured }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function test() {
    setBusy(true);
    try { toast((await api('POST', '/admin/settings/test-s3')).message); } catch (e) { toast(errText(e), 'error'); } finally { setBusy(false); }
  }
  return <button type="button" className="btn btn-quiet" disabled={busy || !configured} onClick={test}>{busy ? 'Testing…' : 'Test S3'}</button>;
}

function TestSmb({ configured }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function test() {
    setBusy(true);
    try { toast((await api('POST', '/admin/settings/test-smb')).message); } catch (e) { toast(errText(e), 'error'); } finally { setBusy(false); }
  }
  return <button type="button" className="btn btn-quiet" disabled={busy || !configured} onClick={test}>{busy ? 'Testing…' : 'Test SMB'}</button>;
}

function Maintenance({ data, onSaved }) {
  const toast = useToast();
  const [on, setOn] = useState(data.maintenance.on);
  const saved = data.fields.find((f) => f.name === 'MAINTENANCE_MESSAGE').value;
  const [message, setMessage] = useState(saved);
  const [busy, setBusy] = useState(false);
  async function save(e) {
    e.preventDefault();
    if (on && !data.maintenance.on && !confirm('Turn on maintenance mode? Everyone but admins is cut off from the server until you turn it off. The app keeps working on their devices.')) return;
    setBusy(true);
    try {
      await api('PUT', '/admin/settings', { values: { MAINTENANCE_MODE: on ? 'true' : 'false', MAINTENANCE_MESSAGE: message.trim() || null } });
      toast(on ? 'Maintenance mode is on' : 'Maintenance mode is off');
      window.dispatchEvent(new Event('mt-site-settings'));
      onSaved();
    } catch (err) { toast(errText(err), 'error'); } finally { setBusy(false); }
  }
  return (
    <form className="panel" onSubmit={save}>
      <h2 className="panel-title">Maintenance mode {data.maintenance.on && <span className="tag tag-off">On</span>}</h2>
      <p className="muted small">While it's on, only admins can sign in and sync. Everyone else sees the message below; the app keeps working on their devices and syncs when you turn it off.</p>
      <label className="check mt-s">
        <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> Maintenance mode on
      </label>
      <Field label="Message" hint="Leave empty for the standard one.">
        {(id) => <input id={id} value={message} maxLength={300} placeholder={data.maintenance.message} onChange={(e) => setMessage(e.target.value)} />}
      </Field>
      <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save maintenance mode'}</button>
    </form>
  );
}

export function SiteSettingsScreen({ me, back }) {
  const { data, error, reload } = useLoad('/admin/settings');
  // Forms keep what was typed; after a save they start again from what the server now has.
  const [round, setRound] = useState(0);
  const saved = () => { reload(); setRound((n) => n + 1); };
  return (
    <div className="screen">
      <header className="screen-head">
        <button type="button" className="back" onClick={back}>Settings</button>
        <h1>Site settings</h1>
      </header>
      <p className="lede">
        Saved here, a setting replaces the server's environment variable of the same name, with no restart. Passwords and keys are
        stored encrypted with the server's {data?.encryptionKey || 'JWT_SECRET'} and never shown again. Clear puts the environment's value back.
      </p>
      {error && <p className="notice notice-warn">{error}</p>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <div key={`${round}-${JSON.stringify(data.fields)}`}>
          <SettingsForm title="Site address" names={['APP_URL']} data={data} onSaved={saved} />
          <SettingsForm title="Currency" names={['CURRENCY']} data={data} onSaved={(v) => { saved(v); api('GET', '/auth/me').then((m) => setCurrency(m.currency)).catch(() => {}); }} />
          <SettingsForm title="Email" names={['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'DKIM_SELECTOR', 'ALERT_EMAIL']} data={data} onSaved={saved}
            intro={`For "Forgot your password?" emails. ${data.email.passwordReset ? 'Working: the sign-in screen offers it.' : data.email.configured ? 'Set the site address too, so emails can link back.' : 'Off until a mail server is set.'}`}>
            <TestEmail me={me} configured={data.email.configured} />
            <EmailAuth configured={data.email.configured} />
          </SettingsForm>
          <SettingsForm title="Sign-up" names={['SIGNUP_MODE']} data={data} onSaved={saved}
            intro="Public sign-up page at /signup, and the landing page at /welcome. New people confirm their email address first." />
          <SettingsForm title="Backups" names={['BACKUP_TARGET', 'BACKUP_TIME', 'S3_BUCKET', 'S3_REGION', 'S3_ENDPOINT', 'S3_PREFIX', 'S3_FORCE_PATH_STYLE', 'S3_SSE', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']}
            data={data} onSaved={saved}
            intro="Where backups go and when. The S3 settings are for any S3-compatible storage: Amazon S3, Backblaze B2, Cloudflare R2, MinIO and others. Save, then test.">
            <TestS3 configured={data.s3.configured} />
          </SettingsForm>
          <SettingsForm title="SMB share" names={['SMB_SHARE', 'SMB_FOLDER', 'SMB_USER', 'SMB_PASSWORD', 'SMB_DOMAIN']} data={data} onSaved={saved}
            intro="A Windows shared folder, a NAS or a Samba server as a place for backups. Choose it under Back up to, above. Save, then test.">
            <TestSmb configured={data.smb?.configured} />
          </SettingsForm>
          <SettingsForm title="Tavvi.app" names={['TAVVI_APP_KEY', 'SIGN_IN_MODE', 'TAVVI_ADMIN_TWO_STEP', 'TAVVI_CLIENT_ID', 'TAVVI_API_URL']} data={data} onSaved={saved}
            intro="Joins the app to your Tavvi.app network: people can sign in with one account, and messages, errors, backups and updates show in the Network Manager. Save the key, press Test, then choose how people sign in. The site address above must be set.">
            <TestTavvi configured={!!data.fields.find((f) => f.name === 'TAVVI_APP_KEY')?.set} />
          </SettingsForm>
          <SettingsForm title="Knowledge Bank" names={['KNOWLEDGE_BANK_URL', 'KNOWLEDGE_BANK_KEY']} data={data} onSaved={saved}
            intro="Your Knowledge Bank: the one place for your AI keys and for what your apps learn about how you work. With it set up, Claude can read a receipt photo when the scanner on the phone needs help (through the bank; this app holds no AI key), and the bank learns from what you approve or turn down in the Claude connector. Not needed once the Tavvi.app key is set: that is used instead. Save, then test.">
            <TestKnowledgeBank configured={!!data.knowledgeBank?.configured} />
          </SettingsForm>
          {data.updater && (
            <section className="panel">
              <h2 className="panel-title">Updates</h2>
              <p className="muted small">When and how new versions install is now set on the Status page, in the Updates panel, next to Update now and the versions you can go back to.</p>
              <a className="btn btn-quiet btn-small" href="#status">Open Status</a>
            </section>
          )}
          <Maintenance data={data} onSaved={saved} />
        </div>
      )}
    </div>
  );
}
