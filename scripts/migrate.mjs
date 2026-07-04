// Applies drizzle/0000_init.sql before `next build` on Vercel.
// The SQL is idempotent (IF NOT EXISTS), so re-running on every deploy is safe,
// and each Neon preview branch migrates itself on first deploy.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { neon } from '@neondatabase/serverless';

const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  console.log('migrate: DATABASE_URL not set — skipping (build without a database)');
  process.exit(0);
}

const dir = dirname(fileURLToPath(import.meta.url));
const raw = readFileSync(join(dir, '..', 'drizzle', '0000_init.sql'), 'utf8');

const statements = raw
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n')
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean);

const sql = neon(url);
for (const stmt of statements) {
  await sql.query(stmt);
}
console.log(`migrate: applied ${statements.length} statements`);
