// Sign in with Tavvi.app Account: the button on the sign-in screen, finishing the sign-in on the way back, and the
// person's Tavvi.app pages and other Lifespan apps on Settings.
import { useEffect, useRef, useState } from 'react';
import { api, session, OfflineError } from './api.js';

export const tavviCodeInUrl = () => new URLSearchParams(/^#tavvi\?(.*)$/.exec(location.hash)?.[1] || '').get('code');

/** Swaps the one-time code from the address for this device's own sign-in. The code is taken out of the address first. */
export function useTavviReturn(onLogin) {
  const [state, setState] = useState(() => (tavviCodeInUrl() ? { busy: true, error: null } : { busy: false, error: null }));
  const done = useRef(false);
  useEffect(() => {
    const code = tavviCodeInUrl();
    if (!code || done.current) return;
    done.current = true;   // a code works once
    history.replaceState(null, '', location.pathname);
    api('POST', '/auth/tavvi', { code }).then(({ token, user }) => {
      session.save(token, user);
      onLogin(user);
    }, (e) => setState({ busy: false, error: e instanceof OfflineError ? "You're offline. Connect to the internet to sign in." : e.message }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

export function TavviButton() {
  return <a className="btn btn-primary btn-block" href="/auth/tavvi/start">Sign in with Tavvi.app Account</a>;
}

/** Settings: what is kept at Tavvi.app, and the person's other apps. Nothing shows where Tavvi.app sign-in is off. */
export function TavviPanel() {
  const [t, setT] = useState(null);
  useEffect(() => { api('GET', '/me/tavvi').then(setT, () => {}); }, []);
  if (!t || (!t.linked && !t.canLink)) return null;
  if (!t.linked) {
    return (
      <section className="panel">
        <h2 className="panel-title">Tavvi.app account</h2>
        <p className="muted small">Use one account for every Lifespan Software app. Sign out, then choose "Sign in with Tavvi.app Account" with the same email address. You are asked for your password here once, and your journeys stay as they are.</p>
      </section>
    );
  }
  const links = [['account', 'Your account', 'Email address, password and two-step sign-in'], ['messages', 'Messages', 'Every conversation and reply']].filter(([k]) => t.links?.[k]);
  return (
    <section className="panel">
      <h2 className="panel-title">Tavvi.app account</h2>
      <p className="muted small">You sign in here with your Tavvi.app account.</p>
      <nav className="link-list" aria-label="Your Tavvi.app account">
        {links.map(([k, label, hint]) => <a key={k} href={t.links[k]} target="_blank" rel="noopener"><span>{label}</span><span className="muted">{hint}</span></a>)}
      </nav>
      {t.apps.length > 0 && (
        <>
          <h3>Your Lifespan apps</h3>
          <nav className="link-list" aria-label="Your Lifespan apps">
            {t.apps.map((a) => <a key={a.url} href={a.url} target="_blank" rel="noopener"><span>{a.name}</span></a>)}
          </nav>
        </>
      )}
    </section>
  );
}

/**
 * The network's ALTCHA check, for a form inside the app. `options` is { script, challenge } from the server, or null
 * where there is none. Calls onAnswer with the answer when the check has run, and with '' when it runs out.
 */
export function RobotCheck({ options, onAnswer }) {
  const box = useRef(null);
  useEffect(() => {
    if (!options) return undefined;
    if (!document.querySelector(`script[src="${options.script}"]`)) document.head.append(Object.assign(document.createElement('script'), { src: options.script, async: true }));
    const w = document.createElement('altcha-widget');
    w.setAttribute('challenge', options.challenge);
    w.setAttribute('auto', 'onload');
    w.setAttribute('configuration', '{"hideFooter":true}');
    const on = (e) => onAnswer(e.detail?.state === 'verified' ? e.detail.payload : '');
    w.addEventListener('statechange', on);
    const holder = box.current;
    holder.append(w);
    return () => { w.removeEventListener('statechange', on); w.remove(); };
  }, [options]); // eslint-disable-line react-hooks/exhaustive-deps
  return options ? <div ref={box} className="mt-s" /> : null;
}
