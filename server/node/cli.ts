/**
 * Server-side admin commands, for whoever runs the server:
 *   node dist/node/server/node/cli.js reset-link <email>     print a one-time password reset link
 *   node dist/node/server/node/cli.js two-step-off <email>   turn off two-step sign-in (lost phone and recovery codes)
 *   node dist/node/server/node/cli.js make-admin <email>     promote a user to admin
 *   node dist/node/server/node/cli.js users                  list users
 *   node dist/node/server/node/cli.js gen-key                print a new random MASTER_KEY
 */
import { randomBytes } from 'node:crypto';
import { loadConfig } from './config.js';
import { createNodeServices } from './services.js';
import { createToken } from '../auth.js';

const [cmd, arg] = process.argv.slice(2);

if (cmd === 'gen-key') {
  console.log(randomBytes(32).toString('base64'));
  process.exit(0);
}

const cfg = loadConfig();
const svc = await createNodeServices(cfg);
const userByEmail = async (email?: string) => {
  if (!email) throw new Error('Pass an email address');
  const u = await svc.db.get<{ id: string; name: string }>('SELECT id, name FROM users WHERE email = ?', [email.toLowerCase()]);
  if (!u) throw new Error(`No user with email ${email}`);
  return u;
};

try {
  switch (cmd) {
    case 'reset-link': {
      const u = await userByEmail(arg);
      const token = await createToken(svc, 'reset', { userId: u.id, ttlHours: 24 });
      const base = cfg.publicUrl ?? `http://localhost:${cfg.port}`;
      console.log(`Reset link for ${u.name} (valid 24 hours):\n${base}/#/reset/${token}`);
      break;
    }
    case 'two-step-off': {
      const u = await userByEmail(arg);
      await svc.db.run('UPDATE users SET totp_secret_enc = NULL, totp_last_step = NULL WHERE id = ?', [u.id]);
      console.log(`Two-step sign-in is now off for ${u.name}. They can sign in with just their password.`);
      break;
    }
    case 'make-admin': {
      const u = await userByEmail(arg);
      await svc.db.run("UPDATE users SET role = 'admin', disabled = 0 WHERE id = ?", [u.id]);
      console.log(`${u.name} is now an admin.`);
      break;
    }
    case 'users': {
      console.table(await svc.db.all('SELECT email, name, role, disabled FROM users ORDER BY created_at'));
      break;
    }
    default:
      console.log('Commands: reset-link <email> | two-step-off <email> | make-admin <email> | users | gen-key');
      process.exitCode = 1;
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
}
