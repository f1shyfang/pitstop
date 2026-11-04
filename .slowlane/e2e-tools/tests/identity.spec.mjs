import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test, expect } from '@playwright/test'
import { setupClerkTestingToken } from '@clerk/testing/playwright'
import { loadAppEnvironment } from '../scripts/env.mjs'
import { classifyBillingSummaryError } from '../scripts/billing-summary-diagnostics.mjs'
import { isPreparedClerkEmailCode } from '../scripts/clerk-email-code-readiness.mjs'
import { reconstructOwnedInvitationToken } from '../scripts/invitation-token.mjs'

test.describe.configure({ mode: 'serial' })

async function users() {
	return JSON.parse(await readFile(resolve(process.cwd(), '.private/clerk-users.json'), 'utf8')).users
}

async function userForPurpose(purpose) {
	const records = await users()
	if (new Set(records.map((user) => user.userId)).size !== records.length) {
		throw new Error('Recorded Clerk fixture subjects must be distinct.')
	}
	const matches = records.filter((user) => user.purpose === purpose)
	if (matches.length !== 1 || typeof matches[0].userId !== 'string') {
		throw new Error(`Expected exactly one recorded Clerk fixture for purpose ${purpose}.`)
	}
	return matches[0]
}

async function createWorkspaceInUi(page, name) {
	await page.goto('/settings/workspaces')
	const section = page.locator('section').filter({
		has: page.getByRole('heading', { name: 'Your workspaces', exact: true }),
	})
	await page.getByRole('button', { name: 'New workspace', exact: true }).click()
	await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
	await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
	const row = section.locator('.info-row').filter({ has: page.getByText(name, { exact: true }) })
	await expect(row.getByRole('button', { name: 'Current workspace', exact: true })).toBeVisible()
	return expectOk(await browserApi(page, '/api/identity/me'), 'read selected workspace')
}

async function signIn(page, user) {
	loadAppEnvironment()
	await setupClerkTestingToken({ page })
	await page.goto('/sign-in')
	const email = page.getByRole('textbox', { name: /email address/i })
	await email.fill(user.email)
	await page.getByRole('button', { name: 'Continue', exact: true }).click()
	await page.getByRole('textbox', { name: /password/i }).fill(user.password)
	await page.getByRole('button', { name: /^(?:Continue|Sign in)$/i }).click()
	const verificationCode = page.getByRole('textbox', { name: 'Enter verification code', exact: true })
	const organizationOption = user.organizationName
		? page.getByText(user.organizationName, { exact: true })
		: null
	const signedInOrOwnOrganizationVisible = async () => {
		const signedIn = !page.url().includes('/sign-in')
		const ownOrganizationVisible = organizationOption
			? await organizationOption.isVisible().catch(() => false)
			: false
		return signedIn || ownOrganizationVisible
	}
	await expect.poll(async () => {
		return await signedInOrOwnOrganizationVisible() || await verificationCode.isVisible().catch(() => false)
	}, { timeout: 25_000 }).toBe(true)
	if (await verificationCode.isVisible().catch(() => false)) {
		if (!user.email.includes('+clerk_test@')) {
			throw new Error('The fixed Clerk test verification code is allowed only for +clerk_test synthetic users.')
		}
		const expectedAttemptId = await page.evaluate(() => {
			const signIn = globalThis.Clerk?.client?.signIn
			return typeof signIn?.id === 'string' ? signIn.id : null
		})
		await page.waitForFunction(isPreparedClerkEmailCode, {
			expectedIdentifier: user.email,
			expectedAttemptId,
		}, { timeout: 10_000 })
		await verificationCode.fill('424242')
	}
	await expect.poll(signedInOrOwnOrganizationVisible, { timeout: 25_000 }).toBe(true)
	if (page.url().includes('/sign-in')) {
		if (!user.organizationId || !user.organizationName) {
			throw new Error('The Clerk organization task requires this synthetic user’s recorded test organization.')
		}
		await organizationOption.click()
	}
	await expect.poll(() => page.url(), { timeout: 25_000 }).not.toContain('/sign-in')
}

async function browserApi(page, path, { method = 'GET', data } = {}) {
	return page.evaluate(async ({ path, method, data }) => {
		const response = await fetch(path, {
			method,
			credentials: 'same-origin',
			cache: 'no-store',
			headers: {
				accept: 'application/json',
				...(data === undefined ? {} : { 'content-type': 'application/json' }),
			},
			...(data === undefined ? {} : { body: JSON.stringify(data) }),
		})
		return { status: response.status, body: await response.json() }
	}, { path, method, data })
}

async function expectOk(response, label) {
	expect(response.status, `${label}: ${JSON.stringify(response.body.error ?? response.body)}`).toBeLessThan(300)
	return response.body.data
}

function captureSafePageFailures(page) {
	const failures = []
	const deferredCommercialRequests = []
	const billingSummaryDiagnostics = []
	const billingSummaryDiagnosticReads = []
	const billingSummarySuccessByWorkspace = new Set()
	const setupRoutes = new Set([
		'/settings/account-setup',
		'/settings/integrations',
		'/settings/warmed',
		'/settings/warmed-accounts',
	])
	page.on('request', (request) => {
		try {
			const url = new URL(request.url())
			if (url.origin !== 'http://127.0.0.1:3200') return
			if (!setupRoutes.has(new URL(page.url()).pathname)) return
			if (
				!/^\/api\/provisioning(?:\/|$)/u.test(url.pathname) &&
				!/^\/api\/billing\/workspaces\/[^/]+\/checkouts(?:\/|$)/u.test(url.pathname) &&
				!/^\/api\/(?:payments?|checkouts?|suppliers?|orders?)(?:\/|$)/u.test(url.pathname)
			)
				return
			const safePath = url.pathname.split('/').map((part) => {
				if (part.includes('@') || part.includes('%40')) return ':redacted'
				if (/^[0-9a-f-]{16,}$/i.test(part) || part.length > 48) return ':id'
				return part
			}).join('/')
			deferredCommercialRequests.push(`${request.method()} ${safePath}`)
		} catch {
			deferredCommercialRequests.push(`${request.method()} [local request]`)
		}
	})
	const safePagePhases = new Set([
		'/brand', '/brand/products', '/brand/competitors', '/radar', '/strategy', '/strategy/new',
		'/strategy/calendar', '/studio', '/studio/library', '/analytics', '/settings/api',
		'/settings/billing', '/settings/integrations', '/settings/integrations/ad-account',
		'/settings/account-setup', '/settings/warmed', '/settings/warmed-accounts',
	])
	page.on('response', (response) => {
		try {
			const url = new URL(response.url())
			if (url.origin !== 'http://127.0.0.1:3200') return
			const billingSummaryMatch = url.pathname.match(/^\/api\/billing\/workspaces\/([^/]+)\/summary$/u)
			if (billingSummaryMatch && response.request().method() === 'GET') {
				const workspaceKey = billingSummaryMatch[1]
				if (response.status() === 200) billingSummarySuccessByWorkspace.add(workspaceKey)
				if (response.status() >= 500 && billingSummaryDiagnostics.length < 20) {
					let phase = 'other'
					try {
						const path = new URL(page.url()).pathname
						if (safePagePhases.has(path)) phase = path
					} catch {}
					const hadPrior200 = billingSummarySuccessByWorkspace.has(workspaceKey)
					const diagnostic = { status: response.status(), code: 'UNKNOWN', category: 'other', phase, hadPrior200 }
					billingSummaryDiagnostics.push(diagnostic)
					billingSummaryDiagnosticReads.push(response.json().then((body) => {
						const { code, category } = classifyBillingSummaryError(body?.error)
						Object.assign(diagnostic, { code, category })
					}).catch(() => {
					}))
				}
			}
			const safePath = url.pathname.split('/').map((part) => {
				if (part.includes('@') || part.includes('%40')) return ':redacted'
				if (/^[0-9a-f-]{16,}$/i.test(part) || part.length > 48) return ':id'
				return part
			}).join('/')
			if (response.status() < 500) return
			failures.push(`HTTP ${response.status()} ${safePath}`)
		} catch {
			if (response.status() >= 500) failures.push(`HTTP ${response.status()} [local response]`)
		}
	})
	page.on('pageerror', (error) => {
		const safeName = /^[A-Za-z][A-Za-z0-9]{0,31}$/.test(error.name) ? error.name : 'Error'
		const safeMessage = error.message
			.replace(/https?:\/\/\S+/gi, '[url]')
			.replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[email]')
			.replace(/\b(?:pk|sk)_(?:test|live)_[A-Za-z0-9_-]+\b/g, '[key]')
			.replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
			.replace(/\b[A-Za-z0-9_-]{36,}\b/g, '[redacted]')
			.slice(0, 120)
		failures.push(`pageerror ${safeName}: ${safeMessage}`)
	})
	return {
		failures,
		deferredCommercialRequests,
		billingSummaryDiagnostics,
		settleBillingSummaryDiagnostics: async () => {
			let timeout
			try {
				await Promise.race([
					Promise.allSettled(billingSummaryDiagnosticReads),
					new Promise((resolve) => { timeout = setTimeout(resolve, 1_000) }),
				])
			} finally {
				clearTimeout(timeout)
			}
		},
	}
}

test('bootstrap, workspace lifecycle, selection, persisted preferences, and signout', async ({ page }) => {
	const owner = await userForPurpose('identity-lifecycle-owner')
	await signIn(page, owner)

	const firstWorkspaceName = `E2E first workspace ${crypto.randomUUID().slice(0, 8)}`
	await page.goto('/settings/workspaces')
	const workspacesSection = page.locator('section').filter({
		has: page.getByRole('heading', { name: 'Your workspaces', exact: true }),
	})
	await page.getByRole('button', { name: 'New workspace', exact: true }).click()
	await page.getByRole('textbox', { name: 'Name', exact: true }).fill(firstWorkspaceName)
	await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
	await expect(workspacesSection.getByText(firstWorkspaceName, { exact: true })).toBeVisible()
	await expect(workspacesSection.getByRole('button', { name: 'Current workspace', exact: true })).toBeVisible()
	const listedWorkspaces = await expectOk(await browserApi(page, '/api/identity/workspaces'), 'list initial workspace')
	expect(listedWorkspaces.items.some((item) => item.name === firstWorkspaceName && item.role === 'owner')).toBe(true)

	const bootstrap = await expectOk(await browserApi(page, '/api/identity/bootstrap', { method: 'POST', data: {} }), 'bootstrap')
	expect(bootstrap.actor.id).toBeTruthy()

	const operationId = crypto.randomUUID()
	const secondWorkspaceName = `E2E second workspace ${operationId.slice(0, 8)}`
	const created = await expectOk(await browserApi(page, '/api/identity/workspaces', {
		method: 'POST', data: { name: secondWorkspaceName, operationId },
	}), 'create workspace')
	const workspace = created.workspace
	expect(workspace.role).toBe('owner')

	await page.reload()
	const firstWorkspaceRow = workspacesSection.locator('.info-row').filter({
		has: page.getByText(firstWorkspaceName, { exact: true }),
	})
	await expect(firstWorkspaceRow.getByRole('button', { name: 'Current workspace', exact: true })).toBeVisible()
	const workspaceSelector = page.locator('button.workspace-select')
	await expect(workspaceSelector).toContainText(firstWorkspaceName)
	await workspaceSelector.click()
	await page.getByRole('button', { name: secondWorkspaceName, exact: true }).click()
	await expect(page.getByText(`Switched to ${secondWorkspaceName}`, { exact: true })).toBeVisible()
	const selectedActor = await expectOk(await browserApi(page, '/api/identity/me'), 'read selected workspace')
	expect(selectedActor.selectedWorkspaceId).toBe(workspace.id)
	await page.goto('/settings/workspaces')
	const secondWorkspaceRow = page.locator('section').filter({
		has: page.getByRole('heading', { name: 'Your workspaces', exact: true }),
	}).locator('.info-row').filter({
		has: page.getByText(secondWorkspaceName, { exact: true }),
	})
	await expect(secondWorkspaceRow.getByRole('button', { name: 'Current workspace', exact: true })).toBeVisible()

	const initial = await expectOk(await browserApi(page, `/api/identity/workspaces/${workspace.id}`), 'read workspace')
	const renamed = `Renamed ${operationId.slice(0, 8)}`
	const updated = await expectOk(await browserApi(page, `/api/identity/workspaces/${workspace.id}`, {
		method: 'PATCH', data: { name: renamed, version: initial.version },
	}), 'rename workspace')
	expect(updated.workspace.name).toBe(renamed)

	const prefs = await expectOk(await browserApi(page, `/api/identity/workspaces/${workspace.id}/preferences`), 'read preferences')
	const saved = await expectOk(await browserApi(page, `/api/identity/workspaces/${workspace.id}/preferences`, {
		method: 'PATCH', data: { workspaceVersion: prefs.workspace.version, language: 'French' },
	}), 'save preferences')
	expect(saved.workspace.language).toBe('French')
	const immediatelyReloaded = await expectOk(await browserApi(page, `/api/identity/workspaces/${workspace.id}/preferences`), 'reread preferences')
	expect(immediatelyReloaded.workspace.language).toBe('French')
	await page.reload()
	const afterNavigation = await expectOk(await browserApi(page, `/api/identity/workspaces/${workspace.id}/preferences`), 'reread after navigation')
	expect(afterNavigation.workspace.language).toBe('French')

	await page.goto('/settings/account')
	await page.getByRole('button', { name: 'Sign out', exact: true }).click()
	await expect(page).toHaveURL('http://127.0.0.1:3200/')
	const signedOutResponse = await page.goto('/api/identity/me')
	expect(signedOutResponse?.status()).toBe(401)
})

test('a separate signed-in actor cannot read or rename another actor workspace', async ({ browser }) => {
	const owner = await userForPurpose('identity-isolation-owner')
	const other = await userForPurpose('identity-isolation-outsider')
	if (owner.userId === other.userId) throw new Error('Isolation fixtures must use distinct Clerk subjects.')
	const ownerContext = await browser.newContext()
	const otherContext = await browser.newContext()
	try {
		const ownerPage = await ownerContext.newPage()
		await signIn(ownerPage, owner)
		await expectOk(await browserApi(ownerPage, '/api/identity/bootstrap', { method: 'POST', data: {} }), 'owner bootstrap')
		const operationId = crypto.randomUUID()
		const created = await expectOk(await browserApi(ownerPage, '/api/identity/workspaces', {
			method: 'POST', data: { name: `Isolation ${operationId.slice(0, 8)}`, operationId },
		}), 'create isolation workspace')
		const workspaceId = created.workspace.id

		const otherPage = await otherContext.newPage()
		await signIn(otherPage, other)
		await expectOk(await browserApi(otherPage, '/api/identity/bootstrap', { method: 'POST', data: {} }), 'other bootstrap')
		const read = await browserApi(otherPage, `/api/identity/workspaces/${workspaceId}`)
		const rename = await browserApi(otherPage, `/api/identity/workspaces/${workspaceId}`, {
			method: 'PATCH', data: { name: 'Unauthorized', version: 1 },
		})
		expect(read.status).toBe(404)
		expect(rename.status).toBe(404)
	} finally {
		await Promise.all([ownerContext.close(), otherContext.close()])
	}
})

test('owner invites a verified member, member access is limited, and owner revocation takes effect', async ({ browser }) => {
	test.skip(true, 'Invitation creation, acceptance, member removal, and replay are deferred by the current MVP flow program.')
	const owner = await userForPurpose('identity-membership-owner')
	const member = await userForPurpose('identity-membership-member')
	const ownerContext = await browser.newContext()
	const ownerPage = await ownerContext.newPage()
	await signIn(ownerPage, owner)
	const ownerBootstrap = await expectOk(await browserApi(ownerPage, '/api/identity/bootstrap', { method: 'POST', data: {} }), 'owner bootstrap')
	const operationId = crypto.randomUUID()
	const created = await expectOk(await browserApi(ownerPage, '/api/identity/workspaces', {
		method: 'POST', data: { name: `Membership ${operationId.slice(0, 8)}`, operationId },
	}), 'create membership workspace')
	const workspaceId = created.workspace.id
	const invitationResult = await expectOk(await browserApi(ownerPage, `/api/identity/workspaces/${workspaceId}/invitations`, {
		method: 'POST', data: { email: member.email },
	}), 'create invitation')
	expect(invitationResult.outcome).toBe('created')
	expect(invitationResult.invitation.email).toBe(member.email)
	expect(invitationResult.invitation.deliveryStatus).toBe('unavailable')
	const token = await reconstructOwnedInvitationToken({
		invitationId: invitationResult.invitation.id,
		workspaceId,
		creatorUserId: ownerBootstrap.actor.id,
		email: member.email,
	})

	const memberContext = await browser.newContext()
	const memberPage = await memberContext.newPage()
	await signIn(memberPage, member)
	const memberBootstrap = await expectOk(await browserApi(memberPage, '/api/identity/bootstrap', { method: 'POST', data: {} }), 'member bootstrap')
	const acceptance = await expectOk(await browserApi(memberPage, '/api/identity/invitations/accept', {
		method: 'POST', data: { token },
	}), 'accept invitation')
	expect(acceptance).toMatchObject({ workspaceId, outcome: 'joined', membershipActive: true })

	const memberWorkspace = await expectOk(await browserApi(memberPage, `/api/identity/workspaces/${workspaceId}`), 'member read workspace')
	expect(memberWorkspace.workspace.role).toBe('member')
	const memberRename = await browserApi(memberPage, `/api/identity/workspaces/${workspaceId}`, {
		method: 'PATCH', data: { name: 'Unauthorized member rename', version: memberWorkspace.version },
	})
	expect(memberRename.status).toBe(403)
	expect(memberRename.body.error.code).toBe('FORBIDDEN')
	const memberTransfer = await browserApi(memberPage, `/api/identity/workspaces/${workspaceId}/transfer`, {
		method: 'POST', data: { targetUserId: ownerBootstrap.actor.id, version: memberWorkspace.version },
	})
	expect(memberTransfer.status).toBe(403)
	expect(memberTransfer.body.error.code).toBe('FORBIDDEN')

	const members = await expectOk(await browserApi(ownerPage, `/api/identity/workspaces/${workspaceId}/members`), 'list workspace members')
	expect(members.items.some((item) => item.userId === memberBootstrap.actor.id)).toBe(true)
	const revoked = await browserApi(ownerPage, `/api/identity/workspaces/${workspaceId}/members/${memberBootstrap.actor.id}`, {
		method: 'DELETE', data: {},
	})
	expect(await expectOk(revoked, 'remove workspace member')).toEqual({ removed: true })
	const deniedRead = await browserApi(memberPage, `/api/identity/workspaces/${workspaceId}`)
	const deniedRename = await browserApi(memberPage, `/api/identity/workspaces/${workspaceId}`, {
		method: 'PATCH', data: { name: 'After revocation', version: memberWorkspace.version },
	})
	expect(deniedRead.status).toBe(404)
	expect(deniedRename.status).toBe(404)
	const removedMemberReplay = await browserApi(memberPage, '/api/identity/invitations/accept', {
		method: 'POST', data: { token },
	})
	expect(removedMemberReplay.status).toBe(422)
	expect(removedMemberReplay.body.error.code).toBe('INVITATION_INVALID')
	await memberPage.goto('/settings/workspaces')
	await expect(memberPage.getByRole('heading', { name: 'No workspaces', exact: true })).toBeVisible()
	await expect(memberPage.getByRole('button', { name: 'New workspace', exact: true })).toBeVisible()
	await ownerContext.close()
	await memberContext.close()
})

test('authenticated workspace switch and domain pages load scoped read views', async ({ page }) => {
	test.setTimeout(90_000)
	const owner = await userForPurpose('identity-domain-reads-owner')
	await signIn(page, owner)
	const { failures, deferredCommercialRequests, billingSummaryDiagnostics, settleBillingSummaryDiagnostics } = captureSafePageFailures(page)
	const runId = crypto.randomUUID().slice(0, 8)
	const currentName = `Domain read current ${runId}`
	const otherName = `Domain read other ${runId}`
	const currentActor = await createWorkspaceInUi(page, currentName)
	await createWorkspaceInUi(page, otherName)
	const workspaceSelector = page.locator('button.workspace-select')
	await workspaceSelector.click()
	await page.getByRole('button', { name: currentName, exact: true }).click()
	await expect(page.getByText(`Switched to ${currentName}`, { exact: true })).toBeVisible()
	const actor = await expectOk(await browserApi(page, '/api/identity/me'), 'read actor workspace')
	const workspaces = await expectOk(await browserApi(page, '/api/identity/workspaces'), 'list actor workspaces')
	const currentWorkspace = workspaces.items.find((item) => item.id === actor.selectedWorkspaceId)
	const otherWorkspace = workspaces.items.find((item) => item.id !== actor.selectedWorkspaceId)
	expect(currentWorkspace).toBeTruthy()
	expect(otherWorkspace).toBeTruthy()
	expect(currentWorkspace.id).toBe(currentActor.selectedWorkspaceId)
	expect(otherWorkspace.name).toBe(otherName)

	const brandReadWorkspaceIds = new Set()
	page.on('request', (request) => {
		try {
			const url = new URL(request.url())
			const match = url.pathname.match(/^\/api\/brand\/([^/]+)\/(?:profile|context)$/)
			if (url.origin === 'http://127.0.0.1:3200' && match) brandReadWorkspaceIds.add(match[1])
		} catch {}
	})
	await page.goto('/brand/products')
	await expect(page.getByRole('heading', { name: 'Products', exact: true })).toBeVisible()
	await expect.poll(() => brandReadWorkspaceIds.has(currentWorkspace.id), { timeout: 15_000 }).toBe(true)

	await expect(workspaceSelector).toContainText(currentWorkspace.name)
	await workspaceSelector.click()
	await page.getByRole('button', { name: otherWorkspace.name, exact: true }).click()
	await expect(page.getByText(`Switched to ${otherWorkspace.name}`, { exact: true })).toBeVisible()
	await expect(workspaceSelector).toContainText(otherWorkspace.name)
	const switchedActor = await expectOk(await browserApi(page, '/api/identity/me'), 'verify switched workspace')
	expect(switchedActor.selectedWorkspaceId).toBe(otherWorkspace.id)
	const switchedBillingSummary = await expectOk(await browserApi(page, `/api/billing/workspaces/${otherWorkspace.id}/summary`), 'read selected workspace billing summary')
	const apiAccess = switchedBillingSummary.capabilities.find(({ capability }) => capability === 'api.access')
	expect(apiAccess).toEqual({
		capability: 'api.access',
		decision: 'unavailable',
		reason: 'approved_mapping_unavailable',
	})
	await expect.poll(() => brandReadWorkspaceIds.has(otherWorkspace.id), { timeout: 15_000 }).toBe(true)

	const pages = [
		{ path: '/brand', heading: 'Brand' },
		{ path: '/brand/products', heading: 'Products' },
		{ path: '/brand/competitors', heading: 'Competitors 0' },
		{ path: '/radar', heading: 'Competitor Radar' },
		{ path: '/strategy', heading: 'Campaign drafts' },
		{ path: '/strategy/new', heading: 'Your audiences' },
		{ path: '/studio', heading: 'Start a workspace creative' },
		{ path: '/studio/library', heading: 'Media' },
		{ path: '/settings/integrations', heading: 'Where Relay posts' },
		{ path: '/settings/integrations/ad-account', heading: 'Paid advertising' },
		{ path: '/analytics', heading: 'Observed performance' },
		{ path: '/settings/billing', heading: 'Settings' },
		{ path: '/settings/api', heading: 'Settings' },
		{ path: '/settings/account-setup', heading: 'Account setup' },
		{ path: '/settings/warmed', heading: 'Account setup' },
		{ path: '/settings/warmed-accounts', heading: 'Account setup' },
	]
	for (const { path, heading } of pages) {
		await page.goto(path)
		if (path === '/brand/competitors') {
			await expect(page.getByRole('heading', { name: 'Competitors 0', exact: true, level: 2 })).toBeVisible()
			await expect(page.getByRole('heading', { name: 'No competitors yet', exact: true })).toBeVisible()
			await expect(page.getByRole('main').getByRole('alert')).toBeHidden()
			continue
		}
		await expect(page.getByRole('heading', { name: heading, exact: true }).first()).toBeVisible()
	}

	await page.goto('/settings/api')
	await expect(page.getByRole('heading', { name: 'API access', exact: true, level: 2 })).toBeVisible()
	await expect(page.getByText('This feature is unavailable during the pilot.', { exact: true })).toBeVisible()

	await page.goto('/strategy/calendar')
	await expect(page.locator('.calendar-toolbar h2')).toBeVisible()
	await expect(page.getByRole('link', { name: 'Calendar', exact: true })).toBeVisible()

	await page.goto('/settings/integrations')
	await expect(page.getByText(/Website tracking is unavailable until the Performance settings component is integrated/)).toBeVisible()
	await expect(page.getByText('Provider connections become available when administrator credentials and required permissions are configured.', { exact: true })).toBeVisible()
	await page.goto('/settings/integrations/ad-account')
	await expect(page.getByText('Meta connection is unavailable because server configuration or secure credential storage is not available. Offline drafts remain available.', { exact: true })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Connect Meta account', exact: true })).toBeDisabled()
	await page.goto('/settings/billing')
	await expect(page.getByRole('heading', { name: 'Billing', exact: true, level: 2 })).toBeVisible()
	await expect(page.getByText('This feature is unavailable during the pilot.', { exact: true })).toBeVisible()
	for (const path of ['/settings/account-setup', '/settings/warmed', '/settings/warmed-accounts']) {
		await page.goto(path)
		await expect(page.getByRole('heading', { name: 'Connect accounts you already own', exact: true })).toBeVisible()
		await expect(page.getByText('Supplier purchasing is deferred during the pilot.', { exact: true })).toBeVisible()
		await expect(page.getByText('Provider connections become available when administrator credentials and required permissions are configured.', { exact: true })).toBeVisible()
		expect(deferredCommercialRequests, `${path} must not call supplier, order, checkout, or payment APIs`).toEqual([])
	}
	expect(deferredCommercialRequests, 'setup routes must not call supplier, order, checkout, or payment APIs').toEqual([])

	await settleBillingSummaryDiagnostics()
	expect(failures, `safe summary of unexpected local 5xx responses and uncaught page errors; billing summary diagnostics ${JSON.stringify(billingSummaryDiagnostics)}`).toEqual([])
})
