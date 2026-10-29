import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { assertRunnerOwnership } from './runner-attestation.mjs'

const cwd = process.cwd()
const runnerScript = resolve(cwd, 'scripts/start-app.mjs')
const correct = spawn(process.execPath, [runnerScript, '--attestation-probe'], { cwd, stdio: 'ignore' })
const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd, stdio: 'ignore' })

function waitForSpawn(child) {
	return new Promise((resolvePromise, rejectPromise) => {
		child.once('spawn', resolvePromise)
		child.once('error', rejectPromise)
	})
}

function commandFor(pid) {
	return execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).trim()
}

try {
	await Promise.all([waitForSpawn(correct), waitForSpawn(unrelated)])
	const common = {
		origin: 'http://127.0.0.1:3200',
		database: 'test_slowlane_backend_20261025',
		host: '127.0.0.1',
		port: 3200,
	}
	assert.equal(assertRunnerOwnership({ ...common, pid: correct.pid }, {
		cwd,
		processCommand: commandFor(correct.pid),
	}), true)
	assert.throws(() => assertRunnerOwnership({ ...common, pid: unrelated.pid }, {
		cwd,
		processCommand: commandFor(unrelated.pid),
	}), /not owned by this private E2E runner/u)
	console.log('Runner ownership probe passed: documented absolute startup argv accepted; unrelated live process rejected.')
} finally {
	correct.kill('SIGTERM')
	unrelated.kill('SIGTERM')
	await Promise.all([correct, unrelated].map((child) => new Promise((resolvePromise) => child.once('exit', resolvePromise))))
}
