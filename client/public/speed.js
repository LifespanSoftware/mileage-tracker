// Counts this page being opened and how fast it felt (Core Web Vitals), for the totals on Status → Visitors and page speed.
// Loaded by the app and by every public page. It keeps nothing on the device and sends no address, account or code: only the
// kind of page, phone or computer, and the measurements, which the server turns into daily totals (server/src/visitors.js).
(() => {
  const ask = navigator.doNotTrack === '1' || navigator.globalPrivacyControl === true;
  const robot = navigator.webdriver;
  if (ask || robot || /bot\b|crawler|spider|headless|lighthouse|pagespeed/i.test(navigator.userAgent)) return;

  const first = location.pathname.split('/')[1];
  const page = { '': 'app', welcome: 'landing', signup: 'signup', confirm: 'signup', help: 'help', privacy: 'info', terms: 'info', cookies: 'info', accessibility: 'info', status: 'info' }[first];
  if (!page) return;
  const device = matchMedia('(max-width: 767px)').matches ? 'phone' : 'computer';
  const send = (body) => {
    try { navigator.sendBeacon('/api/public/visit', new Blob([JSON.stringify({ page, device, ...body })], { type: 'application/json' })); } catch { /* not counted */ }
  };
  let outside = false;
  try { outside = !!document.referrer && new URL(document.referrer).origin !== location.origin; } catch { /* no usable referrer */ }
  send({ opened: true, outside });

  if (typeof PerformanceObserver === 'undefined') return;
  const found = {};
  const watch = (type, each, more) => {
    try { new PerformanceObserver((list) => list.getEntries().forEach(each)).observe({ type, buffered: true, ...more }); } catch { /* this browser doesn't report it */ }
  };
  watch('largest-contentful-paint', (e) => { found.lcp = e.startTime; });
  // Layout shift is scored in bursts: under a second apart, five seconds at most. The worst burst counts.
  let burst = 0, start = 0, last = 0;
  watch('layout-shift', (e) => {
    if (e.hadRecentInput) return;
    if (burst && e.startTime - last < 1000 && e.startTime - start < 5000) burst += e.value;
    else { burst = e.value; start = e.startTime; }
    last = e.startTime;
    found.cls = Math.max(found.cls || 0, burst);
  });
  // The slowest tap or key press, leaving out one odd delay in fifty.
  const taps = new Map();
  watch('event', (e) => {
    if (!e.interactionId) return;
    taps.set(e.interactionId, Math.max(taps.get(e.interactionId) || 0, e.duration));
    const slow = [...taps.values()].sort((a, b) => b - a);
    found.inp = slow[Math.floor(slow.length / 50)];
  }, { durationThreshold: 40 });

  let sent = false;
  const leave = () => {
    if (sent || document.visibilityState !== 'hidden' || found.lcp === undefined) return;
    sent = true;
    send({ lcp: found.lcp, cls: found.cls || 0, ...(found.inp === undefined ? {} : { inp: found.inp }) });
  };
  document.addEventListener('visibilitychange', leave);
})();
