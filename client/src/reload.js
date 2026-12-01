// Reload the page onto the version the server now runs. Pages come from the network, so a reload gets the new
// app; the service worker is asked to update first so it doesn't then offer "A new version is ready".
export async function reloadToNewVersion() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) {
      await reg.update();
      const w = reg.waiting || reg.installing;
      if (w) {
        await new Promise((resolve) => {
          setTimeout(resolve, 8000);
          navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
          const go = () => w.postMessage('skipWaiting');
          if (w.state === 'installed') go();
          else w.addEventListener('statechange', () => { if (w.state === 'installed') go(); });
        });
      }
    }
  } catch { /* reload anyway */ }
  location.reload();
}
