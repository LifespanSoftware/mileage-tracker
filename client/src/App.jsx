import { useEffect, useState } from 'react';
import { ReportArchiveScreen } from './screens/ReportArchive.jsx';
import { CompanyDatesScreen } from './screens/CompanyDates.jsx';
import { CutoffReminders } from './PeriodSettings.jsx';
import { api, session, onSignedOut, OfflineError } from './api.js';
import { TavviButton, RobotCheck, useTavviReturn } from './Tavvi.jsx';
import { passkeysSupported, usePasskey, passkeyErrorText } from './passkey.js';
import { store, useStore } from './store.js';
import { startAutoSync, stopAutoSync, sync } from './sync.js';
import { Field, KeyboardShortcuts, NavIcon, ToastProvider } from './ui.jsx';
import { LogScreen } from './screens/Log.jsx';
import { TripsScreen } from './screens/Trips.jsx';
import { RatesScreen } from './screens/Rates.jsx';
import { FuelScreen } from './screens/Fuel.jsx';
import { ReportScreen } from './screens/Report.jsx';
import { MoreScreen, useSyncStatus } from './screens/More.jsx';
import { UsersScreen, BackupsScreen, ActivityScreen } from './screens/Admin.jsx';
import { ConnectorScreen } from './screens/Connector.jsx';
import { StatusScreen, ErrorLogScreen, JobsScreen, ChecklistScreen } from './screens/Status.jsx';
import { ChangelogScreen } from './screens/Changelog.jsx';
import { SiteSettingsScreen } from './screens/SiteSettings.jsx';
import { AlertsScreen, FeaturesScreen } from './screens/Alerts.jsx';
import { setFeatures, useFeature } from './features.js';
import { setCurrency, onCurrencyChange } from './currency.js';
import { SupportScreen, Announcements } from './Support.jsx';
import { BANNER_HIDDEN_KEY, updateBanner } from './update-banner.js';

const TABS = [
  { id: 'log', label: 'Log', icon: 'log' },
  { id: 'trips', label: 'Journeys', icon: 'trips' },
  { id: 'fuel', label: 'Fuel', icon: 'fuel' },
  { id: 'rates', label: 'Rates', icon: 'rates' },
  { id: 'report', label: 'Report', icon: 'report' },
  { id: 'more', label: 'Settings', icon: 'more' },
];
const SUBPAGES = {
  users: 'more', backups: 'more', activity: 'more', connector: 'more', 'report-archive': 'more', 'company-dates': 'more',
  status: 'more', errors: 'more', jobs: 'more', checklist: 'more', changelog: 'more', 'site-settings': 'more',
  alerts: 'more', features: 'more',
};
// Pages under Settings anyone can open; the rest of SUBPAGES are for admins.
const FOR_EVERYONE = ['report-archive', 'company-dates', 'changelog', 'support'];
// A password reset link from an email: #reset?token=…
// …or an invite from an administrator: #invite?token=…
const resetTokenInUrl = () => {
  const m = /^#(reset|invite)\?(.*)$/.exec(location.hash);
  return m ? { token: new URLSearchParams(m[2]).get('token'), invite: m[1] === 'invite' } : null;
};

function useRoute() {
  const read = () => (location.hash.slice(1) || 'log');
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => { setRoute(read()); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return [route, (r) => { location.hash = r; }];
}

export function App() {
  const [user, setUser] = useState(session.token ? session.user : null);
  const [ready, setReady] = useState(false);
  const [, setCurrencyTick] = useState(0);
  useEffect(() => onCurrencyChange(() => setCurrencyTick((n) => n + 1)), []);
  const [expired, setExpired] = useState(false);
  const [resetToken, setResetToken] = useState(resetTokenInUrl);
  useEffect(() => {
    const on = () => setResetToken(resetTokenInUrl());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  // Open this user's on-device database and start syncing.
  useEffect(() => {
    if (!user) return undefined;
    let cancelled = false;
    (async () => {
      await store.open(user.id);
      if (cancelled) return;
      setReady(true);
      startAutoSync();
      // Refresh profile in the background; offline is fine.
      api('GET', '/auth/me').then(({ user: u, features, currency }) => { session.save(null, u); setUser(u); setFeatures(features); setCurrency(currency); }).catch(() => {});
    })();
    return () => { cancelled = true; stopAutoSync(); };
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => onSignedOut(() => setExpired(true)), []);

  async function signOut(pending) {
    if (pending && !confirm(`${pending} changes haven't synced yet. They stay on this phone and will sync next time you sign in. Sign out?`)) return;
    stopAutoSync();
    // End this device's session on the server too (if it can be reached; the token is forgotten either way).
    await api('POST', '/auth/logout').catch(() => {});
    store.close();
    session.clear();
    setReady(false);
    setUser(null);
    location.hash = '';
  }

  if (resetToken) {
    return (
      <ToastProvider>
        <ResetPassword token={resetToken.token} invite={resetToken.invite} onDone={() => { location.hash = ''; }} />
      </ToastProvider>
    );
  }
  if (!user || expired) {
    return (
      <ToastProvider>
        <Login expiredFor={expired ? user : null} onLogin={(u) => {
          const sameUser = user && u.id === user.id;
          setExpired(false);
          setUser(u);
          if (sameUser) sync();
        }} />
      </ToastProvider>
    );
  }
  if (user.mustChangePassword) {
    return (
      <ToastProvider>
        <FirstPassword user={user} onDone={(u) => { session.save(null, u); setUser(u); }} onSignOut={() => signOut(0)} />
      </ToastProvider>
    );
  }
  if (!ready) return <div className="boot" aria-busy="true" />;
  return (
    <ToastProvider>
      <Shell user={user} setUser={(u) => { session.save(null, u); setUser(u); }} signOut={signOut} />
    </ToastProvider>
  );
}

function Shell({ user, setUser, signOut }) {
  const [rawRoute, go] = useRoute();
  const route = rawRoute.split("?")[0];
  const { meta, pending } = useStore();
  const status = useSyncStatus();
  // Admins still use the server in maintenance mode, so remind them it's on.
  const archiveOn = useFeature('reportArchive');
  const [maintenance, setMaintenance] = useState(null);
  useEffect(() => {
    if (!user.isAdmin) return undefined;
    const check = () => api('GET', '/auth/options').then((o) => setMaintenance(o?.maintenance || null), () => {});
    check();
    // Site settings says when it has changed maintenance mode.
    window.addEventListener('mt-site-settings', check);
    return () => window.removeEventListener('mt-site-settings', check);
  }, [user.isAdmin, rawRoute]);
  const { banner, hide: hideBanner } = useUpdateNotice(user.isAdmin, rawRoute);
  const claimStartDay = meta.claimStartDay || 1;
  const tab = SUBPAGES[route] || (TABS.some((t) => t.id === route) ? route : 'log');
  const page = FOR_EVERYONE.includes(route) || (SUBPAGES[route] && user.isAdmin) ? route : tab;

  return (
    <div className="app">
      <KeyboardShortcuts />
      {maintenance && (
        <a className="syncbar syncbar-maintenance" href="#site-settings">Maintenance mode is on: only admins can use the server. Turn it off on Site settings.</a>
      )}
      <Announcements />
      <SyncBar status={status} pending={pending} />
      {banner && <UpdateBar banner={banner} onHide={hideBanner} />}
      <main id="main">
        <CutoffReminders />
        {page === 'report-archive' && archiveOn && <ReportArchiveScreen back={() => go('more')} />}
        {page === 'company-dates' && <CompanyDatesScreen key={rawRoute} back={() => { const source = new URLSearchParams(rawRoute.split('?')[1] || '').get('back'); go(['report', 'fuel'].includes(source) ? source : 'more'); }} />}
        {page === 'log' && <LogScreen claimStartDay={claimStartDay} />}
        {page === 'trips' && <TripsScreen />}
        {page === 'fuel' && <FuelScreen claimStartDay={claimStartDay} />}
        {page === 'rates' && <RatesScreen />}
        {page === 'report' && <ReportScreen claimStartDay={claimStartDay} />}
        {page === 'more' && <MoreScreen user={user} onUser={setUser} onSignOut={signOut} go={go} />}
        {page === 'users' && <UsersScreen me={user} back={() => go('more')} />}
        {page === 'backups' && <BackupsScreen back={() => go('more')} />}
        {page === 'activity' && <ActivityScreen back={() => go('more')} />}
        {page === 'connector' && <ConnectorScreen back={() => go('more')} />}
        {page === 'status' && <StatusScreen back={() => go('more')} />}
        {page === 'errors' && <ErrorLogScreen back={() => go('more')} />}
        {page === 'jobs' && <JobsScreen back={() => go('more')} />}
        {page === 'checklist' && <ChecklistScreen back={() => go('more')} />}
        {page === 'changelog' && <ChangelogScreen back={() => go('more')} />}
        {page === 'site-settings' && <SiteSettingsScreen me={user} back={() => go('more')} />}
        {page === 'alerts' && <AlertsScreen back={() => go('more')} />}
        {page === 'support' && <SupportScreen user={user} back={() => go('more')} onDeleted={() => signOut(0)} />}
        {page === 'features' && <FeaturesScreen back={() => go('more')} />}
      </main>
      <nav className="tabbar" aria-label="Main">
        {TABS.map((t) => (
          <a key={t.id} href={`#${t.id}`} className={tab === t.id ? 'on' : ''} aria-current={tab === t.id ? 'page' : undefined}>
            <NavIcon name={t.icon} />
            <span>{t.label}</span>
            {t.id === 'more' && banner && <span className="update-dot" role="img" aria-label={`Update available: ${banner.newVersion}`} />}
          </a>
        ))}
      </nav>
    </div>
  );
}

// Admins only: whether a newer version is waiting, read on opening the app and every 10 minutes after, and again
// after a visit to Status (where it may just have been installed). Hide lasts for that version only.
function useUpdateNotice(isAdmin, route) {
  const [u, setU] = useState(null);
  const readHidden = () => { try { return localStorage.getItem(BANNER_HIDDEN_KEY); } catch { return null; } };
  const [hidden, setHidden] = useState(readHidden);
  const onStatus = route.split('?')[0] === 'status';
  useEffect(() => {
    if (!isAdmin) { setU(null); return undefined; }
    let stop = false;
    const read = () => api('GET', '/admin/updates').then((s) => { if (!stop) setU(s); }, () => {});
    read();
    const t = setInterval(read, 10 * 60 * 1000);
    return () => { stop = true; clearInterval(t); };
  }, [isAdmin, onStatus]);
  const banner = isAdmin ? updateBanner(u, hidden, __APP_VERSION__) : null;
  const hide = () => {
    if (!banner) return;
    try { localStorage.setItem(BANNER_HIDDEN_KEY, banner.key); } catch { /* hidden until the app is closed */ }
    setHidden(banner.key);
  };
  return { banner, hide };
}

function UpdateBar({ banner, onHide }) {
  return (
    <div className="updatebar" role="status">
      <p>
        <strong>Update available: {banner.newVersion}</strong> (you have {banner.currentVersion})
        {banner.whatsNew && <span className="updatebar-news">{banner.whatsNew}</span>}
      </p>
      <div className="updatebar-actions">
        <a className="btn btn-small updatebar-go" href={banner.canInstall ? '#status?install=1' : '#status'}>{banner.canInstall ? 'Update now' : 'How to update'}</a>
        <a className="btn btn-small updatebar-more" href={banner.newsUrl || '#status'} {...(banner.newsUrl ? { target: '_blank', rel: 'noreferrer' } : {})}>See what's new</a>
        <button type="button" className="updatebar-hide" onClick={onHide} aria-label={`Hide until the version after ${banner.newVersion}`}>×</button>
      </div>
    </div>
  );
}

function SyncBar({ status, pending }) {
  let text = null;
  let kind = '';
  if (status.state === 'maintenance') { text = `${status.error} ${pending ? `${pending} saved on this phone.` : ''}`.trim(); kind = 'offline'; }
  else if (status.state === 'offline') { text = pending ? `Offline. ${pending} saved on this phone.` : 'Offline. Changes will save on this phone.'; kind = 'offline'; }
  else if (status.state === 'error') { text = `Sync problem: ${status.error}`; kind = 'error'; }
  else if (pending && status.state !== 'syncing') { text = `${pending} waiting to sync`; kind = 'pending'; }
  if (!text) return null;
  return <div className={`syncbar syncbar-${kind}`} role="status">{text}</div>;
}

function Login({ onLogin, expiredFor }) {
  const [username, setUsername] = useState(expiredFor?.username || '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  // Two-step sign-in: the server asks for a code once the password is right.
  const [needCode, setNeedCode] = useState(false);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState(null);
  const [passkeyOptions, setPasskeyOptions] = useState(null);
  const [canReset, setCanReset] = useState(false);
  const [signIn, setSignIn] = useState('local');
  const [robot, setRobot] = useState(null);
  // With Tavvi.app only, /#local still has the password form, so an administrator can get back in.
  const recovery = location.hash === '#local';
  const tavvi = useTavviReturn(onLogin);
  const [canSignUp, setCanSignUp] = useState(false);
  const [maintenance, setMaintenance] = useState(null);
  const [forgot, setForgot] = useState(false);
  useEffect(() => {
    api('GET', '/auth/options').then((o) => { setCanReset(!!o?.passwordReset); setCanSignUp(!!o?.signup); setSignIn(o?.signIn || 'local'); setRobot(o?.altcha || null); setMaintenance(o?.maintenance || null); }, () => {});
  }, []);

  async function submit(e, passkey) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    setCodeError(null);
    try {
      const { token, user } = await api('POST', '/auth/login', { username, password, code: needCode && !passkey ? code.trim() : undefined, passkey, recovery: recovery || undefined });
      session.save(token, user);
      onLogin(user);
    } catch (err) {
      if (err.data?.twoFactorRequired) {
        if (needCode) setCodeError(err.message);
        setNeedCode(true);
        setPasskeyOptions(err.data.passkey || null);
      } else {
        setNeedCode(false);
        setCode('');
        setError(err instanceof OfflineError ? "You're offline. Connect to the internet to sign in." : err.message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function signInWithPasskey() {
    setCodeError(null);
    let answer;
    try {
      answer = await usePasskey(passkeyOptions);
    } catch (err) {
      setCodeError(passkeyErrorText(err));
      return;
    }
    await submit(null, answer);
  }

  if (forgot) return <ForgotPassword username={username} robot={robot} onBack={() => setForgot(false)} />;

  return (
    <main className="login">
      <div className="login-mark" aria-hidden="true">
        <span className="wheel"><span className="wheel-strip"><span>0</span></span></span>
        <span className="wheel"><span className="wheel-strip"><span>0</span></span></span>
        <span className="wheel"><span className="wheel-strip"><span>4</span></span></span>
        <span className="wheel"><span className="wheel-strip"><span>5</span></span></span>
        <span className="wheel wheel-tenths"><span className="wheel-strip"><span>0</span></span></span>
      </div>
      <h1>Mileage</h1>
      <p className="muted">{signIn === 'tavvi' && !recovery ? 'Sign in with your Tavvi.app account.' : 'Sign in with the details your administrator gave you.'}</p>
      {maintenance && <p className="notice notice-warn" role="status">{maintenance} Administrators can still sign in.</p>}
      {expiredFor && <p className="notice">Your session ended. Sign in again to keep syncing. Nothing on this phone has been lost.</p>}
      {tavvi.busy && <p className="notice" role="status">Signing you in…</p>}
      {tavvi.error && <p className="notice notice-warn" role="alert">{tavvi.error}</p>}
      {signIn !== 'local' && !recovery && <TavviButton />}
      {signIn === 'both' && <p className="muted small mt">Or use your Mileage Tracker password:</p>}
      {(signIn !== 'tavvi' || recovery) && <form onSubmit={submit} noValidate>
        <Field label="Email or username">
          {(id) => <input id={id} type="email" value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none" autoComplete="username" autoCorrect="off" spellCheck={false} required />}
        </Field>
        <Field label="Password" error={error}>
          {(id) => <input id={id} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />}
        </Field>
        {needCode && passkeyOptions && passkeysSupported() && (
          <button type="button" className="btn btn-primary btn-block" onClick={signInWithPasskey} disabled={busy}>Use your passkey</button>
        )}
        {needCode && (
          <Field label="Code from your authenticator app" hint="Or one of your recovery codes" error={codeError}>
            {(id) => <input id={id} value={code} onChange={(e) => setCode(e.target.value)} inputMode="text" autoComplete="one-time-code" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus />}
          </Field>
        )}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy || !username || !password || (needCode && !code.trim())}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>}
      {canReset && signIn !== 'tavvi' && <p className="mt"><button type="button" className="link-btn" onClick={() => setForgot(true)}>Forgot your password?</button></p>}
      <p className="mt small">{canSignUp && <><a href="/signup">Create an account</a> · </>}<a href="/welcome">What is Mileage Tracker?</a> · <a href="/help">Help</a> · <a href="/privacy">Privacy</a></p>
    </main>
  );
}

function ForgotPassword({ username: initial, robot, onBack }) {
  const [answer, setAnswer] = useState('');
  const [username, setUsername] = useState(initial || '');
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('POST', '/auth/forgot', { username, altcha: answer || undefined });
      setSent(true);
    } catch (err) {
      setError(err instanceof OfflineError ? "You're offline. Connect to the internet to reset your password." : err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <h1>Reset your password</h1>
      {sent ? (
        <p className="notice">If {username.trim()} is an account that signs in with an email address, a link to choose a new password is on its way. It works for an hour. If nothing arrives, ask your administrator to reset it.</p>
      ) : (
        <>
          <p className="muted">Enter the email address you sign in with and we'll send a link to choose a new password.</p>
          <form onSubmit={submit} noValidate>
            <Field label="Email address" error={error}>
              {(id) => <input id={id} type="email" value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none" autoComplete="username" autoCorrect="off" spellCheck={false} />}
            </Field>
            <RobotCheck options={robot} onAnswer={setAnswer} />
            <button type="submit" className="btn btn-primary btn-block" disabled={busy || !username.trim() || (!!robot && !answer)}>{busy ? 'Sending…' : 'Send reset link'}</button>
          </form>
        </>
      )}
      <button type="button" className="btn btn-quiet btn-block mt" onClick={onBack}>Back to sign in</button>
    </main>
  );
}

/** Opened from the link in a reset email. */
function ResetPassword({ token, invite, onDone }) {
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError(null);
    if (next.length < 8) return setError('Use at least 8 characters');
    if (next !== again) return setError("The two passwords don't match");
    setBusy(true);
    try {
      const r = await api('POST', '/auth/reset', { token, newPassword: next, invite });
      setDone(r?.username || true);
    } catch (err) {
      setError(err instanceof OfflineError ? 'Connect to the internet to set your password' : err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <h1>{invite ? 'Welcome to Mileage Tracker' : 'Choose a new password'}</h1>
      {invite && !done && <p className="muted">You've been invited. Choose a password to finish setting up your account.</p>}
      {done ? (
        <>
          <p className="notice">{invite ? `Your account is ready. Sign in as ${typeof done === 'string' ? done : 'your email address'} with the password you chose.` : 'Your password has been changed and other devices have been signed out.'}</p>
          <button type="button" className="btn btn-primary btn-block" onClick={onDone}>Sign in</button>
        </>
      ) : (
        <form onSubmit={submit} noValidate>
          <Field label="New password" hint="At least 8 characters">
            {(id) => <input id={id} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />}
          </Field>
          <Field label="New password again" error={error}>
            {(id) => <input id={id} type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />}
          </Field>
          <button type="submit" className="btn btn-primary btn-block" disabled={busy || !next || !again}>{busy ? 'Saving…' : 'Save password'}</button>
          <button type="button" className="btn btn-quiet btn-block mt" onClick={onDone}>Cancel</button>
        </form>
      )}
    </main>
  );
}

/** Shown after signing in with a password someone else set: choose your own before going further. */
function FirstPassword({ user, onDone, onSignOut }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError(null);
    if (next.length < 8) return setError('Use at least 8 characters');
    if (next !== again) return setError("The two new passwords don't match");
    setBusy(true);
    try {
      const { token, user: u } = await api('POST', '/auth/password', { currentPassword: current, newPassword: next });
      session.save(token, u);
      onDone(u);
    } catch (err) {
      setError(err instanceof OfflineError ? 'Connect to the internet to set your password' : err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <h1>Choose your password</h1>
      <p className="muted">You're signed in as {user.username}. Replace the password you were given with one only you know.</p>
      <form onSubmit={submit} noValidate>
        <Field label="Password you were given">
          {(id) => <input id={id} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />}
        </Field>
        <Field label="New password" hint="At least 8 characters">
          {(id) => <input id={id} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />}
        </Field>
        <Field label="New password again" error={error}>
          {(id) => <input id={id} type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />}
        </Field>
        <button type="submit" className="btn btn-primary btn-block" disabled={busy || !current || !next || !again}>
          {busy ? 'Saving…' : 'Save password'}
        </button>
        <button type="button" className="btn btn-quiet btn-block mt" onClick={onSignOut}>Sign out</button>
      </form>
    </main>
  );
}


