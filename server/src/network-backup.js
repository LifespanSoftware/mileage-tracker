// Run by the updater before it changes version (scripts/proxmox/mileage-update.sh): when the app runs on the network
// database, asks the Network Manager for a backup of it and waits for it. Does nothing on the app's own database, which
// the updater backs up itself.
import { netdb } from './networkdb.js';

try {
  await netdb.loadChoice();
  if (netdb.onNetwork()) console.log(`The Network Manager made ${(await netdb.bankBackup(process.argv[2] || 'before an update')).file}`);
  process.exit(0);
} catch (e) {
  console.error(`The network database wasn't backed up: ${e.message}`);
  process.exit(1);
}
