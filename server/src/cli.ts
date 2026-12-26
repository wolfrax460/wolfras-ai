import { loadConfig } from './config.js';
import { KeyStore } from './keys.js';

const store = new KeyStore(loadConfig().dataDir);
const [command, ...args] = process.argv.slice(2);
const admin = args.includes('--admin');
const value = args.filter((a) => a !== '--admin').join(' ').trim();

if (command === 'create' && value) {
  const { key, record } = store.create(value, admin);
  console.log(`Created ${admin ? 'ADMIN ' : ''}key "${record.name}" (id ${record.id}).`);
  console.log('Copy it now, it is not stored and cannot be shown again:\n');
  console.log(key);
} else if (command === 'list') {
  const rows = store.list();
  if (!rows.length) console.log('No keys yet.');
  for (const r of rows) {
    console.log([r.id, r.admin ? 'admin' : 'user ', r.revokedAt ? 'revoked' : 'active ', r.createdAt, r.name].join('  '));
  }
} else if (command === 'revoke' && value) {
  if (store.revoke(value)) console.log(`Revoked ${value}.`);
  else {
    console.error(`No active key with id ${value}.`);
    process.exitCode = 1;
  }
} else {
  console.log('Usage:\n  npm run keys -- create <name> [--admin]\n  npm run keys -- list\n  npm run keys -- revoke <id>');
  process.exitCode = 1;
}
