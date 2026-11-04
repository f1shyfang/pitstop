import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { access, chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadAppEnvironment } from './env.mjs'
import postgres from 'postgres'
import { runnerDatabaseUrl, runnerTarget } from './runner-target.mjs'

if (process.argv[2] === '--attestation-probe') {
	setInterval(() => {}, 1_000)
} else {
	await startApp()
}

async function startApp() {
// Mark these as intentionally empty before reading .env.local. The wrapper's
// loader skips variables already present in process.env, and Next.js preserves
// defined process values over its own .env.local load in the app child.
process.env.PROVISIONING_SUPPLIER_BASE_URL = ''
process.env.PROVISIONING_SUPPLIER_API_KEY = ''
loadAppEnvironment()
const { appHost: host, appPort: port, database: databaseName } = runnerTarget
const databaseUrl = runnerDatabaseUrl()
const targetSql = postgres(databaseUrl, { max: 1, prepare: false, connect_timeout: 5, idle_timeout: 5 })
let databaseOid
try {
	const [row] = await targetSql`select current_database() as name, oid::text from pg_database where datname = current_database()`
	if (row?.name !== databaseName || row.oid !== runnerTarget.databaseOid) {
		throw new Error('Dedicated browser-test database identity check failed.')
	}
	databaseOid = row.oid
} finally {
	await targetSql.end({ timeout: 5 })
}
const workspaceRoot = resolve(process.cwd(), '../..')
const privateDir = resolve(process.cwd(), '.private')
const attestationPath = resolve(privateDir, 'runtime-attestation.json')
const invitationKeyPath = resolve(privateDir, `invitation-signing-key-${process.pid}.json`)
await mkdir(privateDir, { recursive: true, mode: 0o700 })
await rm(attestationPath, { force: true })
await rm(invitationKeyPath, { force: true })

const invitationKeyId = randomBytes(12).toString('hex')
const invitationKey = randomBytes(32).toString('base64url')
await writeFile(invitationKeyPath, JSON.stringify({ keyId: invitationKeyId, key: invitationKey }), { mode: 0o600 })
await chmod(invitationKeyPath, 0o600)

// Next.js gives existing process variables precedence over .env.local. Pin both
// database variables to the isolated native test database for this process.
process.env.DATABASE_URL = databaseUrl
process.env.DATABASE_URL_UNPOOLED = databaseUrl
process.env.APP_ORIGIN = `http://${host}:${port}`
process.env.HOSTNAME = host
process.env.PORT = String(port)
process.env.INVITATION_SIGNING_KEYS = JSON.stringify({ [invitationKeyId]: invitationKey })
process.env.INVITATION_ACTIVE_KEY_ID = invitationKeyId
process.env.INVITATION_DELIVERY = 'disabled'
process.env.CLERK_WORKSPACE_INVITES_VERIFIED = 'false'

try {
	await access(resolve(workspaceRoot, 'apps/web/package.json'))
} catch {
	throw new Error('Could not verify apps/web/package.json from the E2E tools directory.')
}

const child = spawn('pnpm', ['--filter', '@repo/web', 'exec', 'next', 'dev', '--hostname', host, '--port', String(port)], {
	stdio: ['inherit', 'pipe', 'pipe'],
	env: process.env,
	cwd: workspaceRoot,
})
let outputTail = ''
let attested = false
let readyTimer
const forward = (stream, target) => {
	stream.on('data', (buffer) => {
		const chunk = buffer.toString()
		target.write(chunk)
		outputTail = `${outputTail}${chunk}`.slice(-4000)
		if (!attested && /ready\s+in\s+[\d.]+\s*(?:ms|s)/iu.test(outputTail)) {
			attested = true
			clearTimeout(readyTimer)
			try {
				writeFileSync(attestationPath, JSON.stringify({
					origin: `http://${host}:${port}`,
					host,
					port,
					database: databaseName,
					databaseOid,
					databaseHost: runnerTarget.host,
					databasePort: runnerTarget.port,
					pid: process.pid,
					startedAt: new Date().toISOString(),
				}), { mode: 0o600 })
			} catch {
				console.error('Could not write local E2E runner attestation.')
				child.kill('SIGTERM')
			}
		}
	})
}
forward(child.stdout, process.stdout)
forward(child.stderr, process.stderr)
readyTimer = setTimeout(() => {
	if (!attested) {
		console.error('Local Next.js server did not report readiness; no E2E runner attestation was issued.')
		child.kill('SIGTERM')
	}
}, 180_000)
child.on('exit', (code, signal) => {
	clearTimeout(readyTimer)
	rm(attestationPath, { force: true }).catch(() => undefined)
	rm(invitationKeyPath, { force: true }).catch(() => undefined)
	if (!attested) {
		console.error('Local Next.js process exited before readiness; no E2E runner attestation was issued.')
		process.exitCode = 1
	} else {
		process.exitCode = code ?? (signal ? 1 : 0)
	}
})
for (const signal of ['SIGINT', 'SIGTERM']) {
	process.on(signal, () => {
		clearTimeout(readyTimer)
		child.kill(signal)
	})
}
}
