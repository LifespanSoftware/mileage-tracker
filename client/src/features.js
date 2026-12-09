// Which parts of the app the server has switched on (Settings, Feature flags). Kept on the device so the
// app looks the same offline; refreshed each time the app checks who is signed in. Everything is on until
// the server says otherwise.
import { useEffect, useState } from 'react';

const KEY = 'mt.features';
let current = {};
try { current = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { current = {}; }
const listeners = new Set();

export function setFeatures(next) {
  if (!next || typeof next !== 'object') return;
  current = { ...next };
  try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* storage unavailable */ }
  listeners.forEach((fn) => fn(current));
}

export const featureOn = (name) => current[name] !== false;

/** For features that need the server to say yes (like AI through the Knowledge Bank): off unless it has. */
export function useFeatureConfirmed(name) {
  useFeature(name);
  return current[name] === true;
}

export function useFeature(name) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const fn = () => setTick((n) => n + 1);
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, []);
  return featureOn(name);
}
