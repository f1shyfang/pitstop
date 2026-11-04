import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test, expect } from '@playwright/test'
import { setupClerkTestingToken } from '@clerk/testing/playwright'
import { loadAppEnvironment } from '../../scripts/env.mjs'
import { isPreparedClerkEmailCode } from '../../scripts/clerk-email-code-readiness.mjs'

test.describe.configure({ mode: 'serial' })

async function users() {
  return JSON.parse(
    await readFile(resolve(process.cwd(), '.private/clerk-users.json'), 'utf8'),
  ).users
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

async function signIn(page, user) {
  loadAppEnvironment()
  await setupClerkTestingToken({ page })
  await page.goto('/sign-in')
  await page.getByRole('textbox', { name: /email address/i }).fill(user.email)
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByRole('textbox', { name: /password/i }).fill(user.password)
  await page.getByRole('button', { name: /^(?:Continue|Sign in)$/i }).click()

  const verificationCode = page.getByRole('textbox', {
    name: 'Enter verification code',
    exact: true,
  })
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
    return (
      (await signedInOrOwnOrganizationVisible()) ||
      (await verificationCode.isVisible().catch(() => false))
    )
  }, { timeout: 25_000 }).toBe(true)

  if (await verificationCode.isVisible().catch(() => false)) {
    if (!user.email.includes('+clerk_test@')) {
      throw new Error(
        'The fixed Clerk test verification code is allowed only for +clerk_test synthetic users.',
      )
    }
    const expectedAttemptId = await page.evaluate(() => {
      const signIn = globalThis.Clerk?.client?.signIn
      return typeof signIn?.id === 'string' ? signIn.id : null
    })
    await page.waitForFunction(
      isPreparedClerkEmailCode,
      { expectedIdentifier: user.email, expectedAttemptId },
      { timeout: 10_000 },
    )
    await verificationCode.fill('424242')
  }

  await expect.poll(signedInOrOwnOrganizationVisible, { timeout: 25_000 }).toBe(true)
  if (page.url().includes('/sign-in')) {
    if (!user.organizationId || !user.organizationName) {
      throw new Error(
        'The Clerk organization task requires this synthetic user’s recorded test organization.',
      )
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
  expect(
    response.status,
    `${label}: ${JSON.stringify(response.body.error ?? response.body)}`,
  ).toBeLessThan(300)
  return response.body.data
}

async function expectBrandFieldValue(page, value) {
  const field = page.locator('button.brand-field').filter({
    has: page.getByText(value, { exact: true }),
  })
  await expect(field).toBeVisible()
}

async function createWorkspace(page, name) {
  await page.goto('/settings/workspaces')
  const section = page.locator('section').filter({
    has: page.getByRole('heading', { name: 'Your workspaces', exact: true }),
  })
  await page.getByRole('button', { name: 'New workspace', exact: true }).click()
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
  await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
  const row = section.locator('.info-row').filter({
    has: page.getByText(name, { exact: true }),
  })
  await expect(row.getByRole('button', { name: 'Current workspace', exact: true })).toBeVisible()
  const actor = await expectOk(
    await browserApi(page, '/api/identity/me'),
    'read selected workspace',
  )
  expect(actor.selectedWorkspaceId).toBeTruthy()
  return actor.selectedWorkspaceId
}

test(
  'saves Brand profile and offer text, preserves a text product, and isolates workspaces',
  async ({ page }) => {
    const owner = await userForPurpose('brand-profile-isolation-owner')
    await signIn(page, owner)

    const apiFailures = []
    page.on('response', (response) => {
      try {
        const url = new URL(response.url())
        if (
          url.origin === 'http://127.0.0.1:3200' &&
          /^\/api\/(?:brand|identity)\//u.test(url.pathname) &&
          response.status() >= 500
        ) {
          apiFailures.push(response.status())
        }
      } catch {}
    })

    const runId = randomUUID().slice(0, 8)
    const primaryName = `Brand journey primary ${runId}`
    const primaryWorkspaceId = await createWorkspace(page, primaryName)

    await page.goto('/brand')
    const nameField = page.getByRole('button', { name: /Name\s+Add name/u })
    await expect(nameField).toBeVisible()
    const initialProfile = await expectOk(
      await browserApi(page, `/api/brand/${primaryWorkspaceId}/profile`),
      'read empty Brand profile',
    )
    expect(initialProfile.revision).toBe(0)
    expect(initialProfile.fields.name).toBeUndefined()

    await nameField.click()
    let dialog = page.getByRole('dialog')
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Canceled Brand draft')
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.getByRole('button', { name: /Name\s+Add name/u })).toBeVisible()
    const afterCancel = await expectOk(
      await browserApi(page, `/api/brand/${primaryWorkspaceId}/profile`),
      'verify Cancel made no write',
    )
    expect(afterCancel.revision).toBe(initialProfile.revision)
    expect(afterCancel.fields.name).toBeUndefined()

    const savedName = `Saved Brand ${runId}`
    await page.getByRole('button', { name: /Name\s+Add name/u }).click()
    dialog = page.getByRole('dialog')
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(savedName)
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Brand details saved.', { exact: true })).toBeVisible()
    await expectBrandFieldValue(page, savedName)
    await page.reload()
    await expectBrandFieldValue(page, savedName)
    const savedProfile = await expectOk(
      await browserApi(page, `/api/brand/${primaryWorkspaceId}/profile`),
      'verify saved profile',
    )
    expect(savedProfile.fields.name.value).toBe(savedName)

    const serviceText = `Service text ${runId}`
    await page.goto('/brand/products')
    await expect(page.getByRole('heading', { name: 'Products', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'A service', exact: true }).click()
    const service = page.getByRole('textbox', { name: 'Describe your service', exact: true })
    await service.fill(serviceText)
    await page.getByRole('button', { name: 'Save service details', exact: true }).click()
    await expect(page.getByText('Service description saved.', { exact: true })).toBeVisible()
    await page.reload()
    await expect(
      page.getByRole('textbox', { name: 'Describe your service', exact: true }),
    ).toHaveValue(serviceText)

    const productName = `Text product ${runId}`
    await page.getByRole('button', { name: 'Add product', exact: true }).click()
    dialog = page.getByRole('dialog')
    await dialog.getByRole('textbox', { name: 'Product name', exact: true }).fill(productName)
    await dialog
      .getByRole('textbox', { name: 'Description', exact: true })
      .fill(`Description ${runId}`)
    await dialog.getByRole('textbox', { name: 'Display price', exact: true }).fill('From $12')
    await dialog.getByRole('button', { name: 'Save product', exact: true }).click()
    await expect(page.getByText('Product saved.', { exact: true })).toBeVisible()
    await expect(page.getByText(productName, { exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByText(productName, { exact: true })).toBeVisible()
    const withProduct = await expectOk(
      await browserApi(page, `/api/brand/${primaryWorkspaceId}/products`),
      'verify text-only product',
    )
    expect(withProduct.some((product) => product.name === productName)).toBe(true)

    await page.getByRole('button', { name: 'Products', exact: true }).click()
    const servicePreserved = await expectOk(
      await browserApi(page, `/api/brand/${primaryWorkspaceId}/profile`),
      'verify inactive service text is retained',
    )
    expect(servicePreserved.serviceDescription.value).toBe(serviceText)

    const emptyWorkspaceName = `Brand journey empty ${runId}`
    const emptyWorkspaceId = await createWorkspace(page, emptyWorkspaceName)
    await page.goto('/brand')
    await expect(page.getByRole('button', { name: /Name\s+Add name/u })).toBeVisible()
    await expect(page.getByText(savedName, { exact: true })).toHaveCount(0)
    const emptyProfile = await expectOk(
      await browserApi(page, `/api/brand/${emptyWorkspaceId}/profile`),
      'verify second workspace is empty',
    )
    expect(emptyProfile.revision).toBe(0)
    expect(emptyProfile.fields.name).toBeUndefined()

    await page.goto('/brand/products')
    await expect(page.getByText('No products on file yet.', { exact: true })).toBeVisible()
    await expect(
      page.getByRole('textbox', { name: 'Describe your service', exact: true }),
    ).toHaveCount(0)

    const workspaceSelector = page.locator('button.workspace-select')
    await expect(workspaceSelector).toContainText(emptyWorkspaceName)
    await workspaceSelector.click()
    await page.getByRole('button', { name: primaryName, exact: true }).click()
    await expect(page.getByText(`Switched to ${primaryName}`, { exact: true })).toBeVisible()
    const selected = await expectOk(
      await browserApi(page, '/api/identity/me'),
      'verify return to primary workspace',
    )
    expect(selected.selectedWorkspaceId).toBe(primaryWorkspaceId)

    await page.goto('/brand/products')
    await expect(page.getByText(productName, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'A service', exact: true }).click()
    await expect(
      page.getByRole('textbox', { name: 'Describe your service', exact: true }),
    ).toHaveValue(serviceText)
    expect(apiFailures).toEqual([])
  },
)

test(
  'saves voice, promotion, pronunciation, website, and archives ' +
    'a text product through the Brand UI',
  async ({ page }) => {
    const owner = await userForPurpose('brand-knowledge-owner')
    await signIn(page, owner)

    const apiFailures = []
    const refreshRequests = []
    page.on('response', (response) => {
      try {
        const url = new URL(response.url())
        if (
          url.origin === 'http://127.0.0.1:3200' &&
          /^\/api\/(?:brand|identity)\//u.test(url.pathname) &&
          response.status() >= 500
        ) {
          apiFailures.push(response.status())
        }
      } catch {}
    })
    page.on('request', (request) => {
      try {
        const url = new URL(request.url())
        if (
          url.origin === 'http://127.0.0.1:3200' &&
          /^\/api\/brand\/[^/]+\/refresh(?:\/|$)/u.test(url.pathname)
        ) {
          refreshRequests.push(url.pathname)
        }
      } catch {}
    })

    const runId = randomUUID().slice(0, 8)
    const workspaceName = `Brand knowledge journey ${runId}`
    const workspaceId = await createWorkspace(page, workspaceName)
    const profilePath = `/api/brand/${workspaceId}/profile`
    const contextPath = `/api/brand/${workspaceId}/context`

    await page.goto('/brand')
    const doRules = page.locator('.rules').first()
    const firstRule = `Keep wording plain ${runId}`
    const secondRule = `Use short sentences ${runId}`
    const addRule = doRules.getByRole('textbox', { name: 'Add a do rule', exact: true })
    await addRule.fill(firstRule)
    await doRules.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(doRules.getByText(firstRule, { exact: true })).toBeVisible()
    await addRule.fill(secondRule)
    await doRules.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(doRules.locator('.info-row > span')).toHaveText([firstRule, secondRule])
    const orderedRules = await expectOk(
      await browserApi(page, profilePath),
      'verify ordered voice rules',
    )
    expect(
      orderedRules.rules
        .filter((rule) => rule.kind === 'do')
        .sort((left, right) => left.ordinal - right.ordinal)
        .map((rule) => rule.text),
    ).toEqual([firstRule, secondRule])

    await page.reload()
    const reloadedRules = page.locator('.rules').first()
    await expect(reloadedRules.locator('.info-row > span')).toHaveText([firstRule, secondRule])
    await reloadedRules
      .getByRole('button', {
        name: `Remove Do: ${firstRule}`,
        exact: true,
      })
      .click()
    await expect(reloadedRules.getByText(firstRule, { exact: true })).toHaveCount(0)
    await expect(reloadedRules.getByText(secondRule, { exact: true })).toBeVisible()
    const remainingRules = await expectOk(
      await browserApi(page, profilePath),
      'verify voice rule removal',
    )
    expect(remainingRules.rules.filter((rule) => rule.kind === 'do').map((rule) => rule.text))
      .toEqual([secondRule])
    await page.reload()
    await expect(
      page.locator('.rules').first().locator('.info-row > span'),
    ).toHaveText([secondRule])

    const promotion = page.locator('section').filter({
      has: page.getByRole('heading', { name: 'Current promotion', exact: true }),
    })
    const offer = `Exact launch wording ${runId}`
    const expiredLastDay = '2000-01-01'
    await promotion.getByRole('textbox', { name: 'Your current offer', exact: true }).fill(offer)
    await promotion.getByLabel('Last day, optional', { exact: true }).fill(expiredLastDay)
    await promotion.getByRole('button', { name: 'Save offer', exact: true }).click()
    await expect(promotion.locator('p').filter({ hasText: offer })).toContainText('Expired')
    await expect(
      promotion.locator('p').filter({ hasText: offer }),
    ).toContainText(`${expiredLastDay} inclusive (UTC fallback)`)
    const contextWithExpiredOffer = await expectOk(
      await browserApi(page, contextPath),
      'verify expired offer and UTC fallback',
    )
    expect(contextWithExpiredOffer).toMatchObject({
      timezone: 'UTC',
      timezoneSource: 'utc-fallback',
      promotion: null,
    })
    const savedOffer = await expectOk(
      await browserApi(page, profilePath),
      'verify exact saved offer',
    )
    expect(savedOffer.promotion).toEqual({ text: offer, lastDay: expiredLastDay })

    await promotion.getByRole('button', { name: 'No offer', exact: true }).click()
    await expect(promotion.getByText('No promotion saved.', { exact: true })).toBeVisible()
    const clearedOffer = await expectOk(
      await browserApi(page, profilePath),
      'verify promotion clear',
    )
    expect(clearedOffer.promotion).toBeNull()
    await page.reload()
    await expect(
      page.locator('section').filter({
        has: page.getByRole('heading', { name: 'Current promotion', exact: true }),
      }).getByText('No promotion saved.', { exact: true }),
    ).toBeVisible()

    const name = `Pronunciation Brand ${runId}`
    await page.getByRole('button', { name: /Name\s+Add name/u }).click()
    let dialog = page.getByRole('dialog')
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expectBrandFieldValue(page, name)

    const pronunciation = page.locator('section').filter({
      has: page.getByRole('heading', { name: 'How Relay says your names', exact: true }),
    })
    await pronunciation.getByRole('button', { name: 'Edit', exact: true }).click()
    dialog = page.getByRole('dialog')
    const pronunciationText = `Say ${runId} as written`
    await dialog
      .getByRole('textbox', { name: 'Pronunciation', exact: true })
      .fill(pronunciationText)
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(pronunciation.getByText(pronunciationText, { exact: true })).toBeVisible()
    const confirmationText = 'Confirmed for the currently available text and audio.'
    await pronunciation.getByRole('button', { name: 'Yes, that’s right', exact: true }).click()
    await expect(
      pronunciation.getByText(confirmationText, { exact: true }),
    ).toBeVisible()
    const confirmedContext = await expectOk(
      await browserApi(page, contextPath),
      'verify pronunciation confirmation',
    )
    expect(confirmedContext.pronunciation.confirmed).toBe(true)

    const changedName = `Updated pronunciation Brand ${runId}`
    await page.locator('button.brand-field').filter({
      has: page.getByText('Name', { exact: true }),
    }).click()
    dialog = page.getByRole('dialog')
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(changedName)
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expectBrandFieldValue(page, changedName)
    await expect(
      pronunciation.getByText(confirmationText, { exact: true }),
    ).toHaveCount(0)
    const invalidatedContext = await expectOk(
      await browserApi(page, contextPath),
      'verify name edit invalidates pronunciation confirmation',
    )
    expect(invalidatedContext.pronunciation.confirmed).toBe(false)
    const afterNameChange = await expectOk(
      await browserApi(page, profilePath),
      'verify pronunciation text remains saved',
    )
    expect(afterNameChange.pronunciation.text.value).toBe(pronunciationText)
    expect(afterNameChange.pronunciation.confirmedAt).toBeNull()

    const website = `https://example.test/brand-${runId}`
    await page.getByRole('button', { name: 'Edit website', exact: true }).click()
    dialog = page.getByRole('dialog')
    await dialog.getByRole('textbox', { name: 'Website', exact: true }).fill(website)
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText(website, { exact: true })).toBeVisible()
    const savedWebsite = await expectOk(
      await browserApi(page, profilePath),
      'verify website URL save without refresh',
    )
    expect(savedWebsite.website.value).toBe(website)
    await page.reload()
    await expect(page.getByText(website, { exact: true })).toBeVisible()

    await page.goto('/brand/products')
    await page.getByRole('button', { name: 'Add product', exact: true }).click()
    dialog = page.getByRole('dialog')
    const productName = `Archive candidate ${runId}`
    await dialog.getByRole('textbox', { name: 'Product name', exact: true }).fill(productName)
    await dialog
      .getByRole('textbox', { name: 'Description', exact: true })
      .fill(`Text only ${runId}`)
    await dialog.getByRole('textbox', { name: 'Display price', exact: true }).fill('From $12')
    await dialog.getByRole('button', { name: 'Save product', exact: true }).click()
    await expect(page.getByText('Product saved.', { exact: true })).toBeVisible()
    await expect(page.getByText(productName, { exact: true })).toBeVisible()
    await page.reload()
    const productRow = page.locator('.info-row').filter({
      has: page.getByText(productName, { exact: true }),
    })
    await expect(productRow).toBeVisible()
    await productRow.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(
      page.getByText('Product removed from active products.', { exact: true }),
    ).toBeVisible()
    await expect(page.getByText(productName, { exact: true })).toHaveCount(0)
    const activeProductProfile = await expectOk(
      await browserApi(page, profilePath),
      'verify archived product is absent from the active profile',
    )
    expect(
      activeProductProfile.products.some((product) => product.name === productName),
    ).toBe(false)
    const futureContext = await expectOk(
      await browserApi(page, contextPath),
      'verify archived product is absent from future context',
    )
    expect(
      futureContext.products.some((product) => product.name === productName),
    ).toBe(false)
    await page.reload()
    await expect(page.getByText(productName, { exact: true })).toHaveCount(0)

    expect(refreshRequests).toEqual([])
    expect(apiFailures).toEqual([])
  },
)
