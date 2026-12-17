// The update-available bar (knowledge-bank ADMIN_STANDARD.md "Update available banner"): when a newer version
// is waiting, admins see a bright bar on every screen with both versions and one line of what's new. It can be
// hidden for that version only; the next version brings it back. Pure, for the unit test.

export const BANNER_HIDDEN_KEY = 'mt.update-banner-hidden';

/**
 * From GET /api/admin/updates: { key, newVersion, currentVersion, whatsNew, canInstall, newsUrl } or null when nothing
 * newer is waiting, an update is already installing, or the bar was hidden for this version.
 */
export function updateBanner(u, hiddenFor, running) {
  if (!u?.available || !u.latest?.version) return null;
  if (u.state === 'installing') return null;
  const key = u.latest.sha || u.latest.version;
  if (hiddenFor && hiddenFor === key) return null;
  return {
    key,
    newVersion: u.latest.version,
    currentVersion: u.current?.version || running || '',
    whatsNew: u.whatsNew || '',
    // Only an installation with the updater on its container can update from the app; others say how instead.
    canInstall: !!u.present,
    // The full list of changes: the changelog on GitHub (the app's own What's new only has the running version).
    newsUrl: u.repo ? `https://github.com/${u.repo}/blob/main/CHANGELOG.md` : '',
  };
}
