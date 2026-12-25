// Create an admin, or reset an existing account to admin with a new password (and two-step sign-in off). With Tavvi.app
// only, it also opens the recovery address (/#local) to them for 24 hours, or until they sign in with Tavvi.app:
//   docker compose exec app npm run create-admin -- <username> <password>
import { closeDatabase, migrate, query } from './db.js';
import { chooseDatabase } from './networkdb.js';
import { hashPassword } from './auth.js';

const [username, password] = process.argv.slice(2);
if (!username || !password || password.length < 8) {
  console.error('Usage: npm run create-admin -- <username> <password (8+ characters)>');
  process.exit(1);
}
await chooseDatabase();
await migrate();
await query(
  `INSERT INTO users (username, display_name, password_hash, is_admin, recovery_until)
   VALUES ($1, $1, $2, true, now() + interval '24 hours')
   ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash, is_admin=true, is_active=true,
     token_version=users.token_version+1, updated_at=now(),
     totp_enabled=false, totp_secret=NULL, recovery_codes='[]'::jsonb,
     recovery_until=EXCLUDED.recovery_until`,
  [username.toLowerCase(), await hashPassword(password)]
);
console.log(`Admin "${username.toLowerCase()}" is ready. If people sign in with Tavvi.app only, use the password at /#local within 24 hours.`);
await closeDatabase();
