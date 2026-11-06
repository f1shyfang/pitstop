import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const postgres = require('postgres');
const url = execFileSync('neon', ['connection-string', 'br-twilight-grass-a78nziti', '--project-id', 'empty-water-40914422', '--ssl', 'verify-full'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const parsed = new URL(url);
const sql = postgres(url, { max: 1, prepare: false, connect_timeout: 10, connection: { default_transaction_read_only: 'on', statement_timeout: 5000 } });
try {
  const result = await sql`select 1 as database_readiness`;
  console.log(JSON.stringify({ host: parsed.hostname, result, verdict: 'VERIFIED' }));
} catch (error) {
  console.log(JSON.stringify({host: parsed.hostname, name: error.name, code: error.code, message: error.message.replaceAll(url, '[redacted]'), verdict: 'NOT VERIFIED' }));
  process.exitCode = 1;
} finally { await sql.end({timeout: 1}); }
