import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyBillingSummaryError } from './billing-summary-diagnostics.mjs'

test('classifies known billing summary configuration messages to fixed labels', () => {
	assert.deepEqual(classifyBillingSummaryError({
		code: 'CONFIGURATION_UNAVAILABLE',
		message: 'An existing owner billing account needs an explicit workspace link.',
	}), { code: 'CONFIGURATION_UNAVAILABLE', category: 'owner_link_required' })
	assert.deepEqual(classifyBillingSummaryError({
		code: 'CONFIGURATION_UNAVAILABLE',
		message: 'Workspace billing is not configured.',
	}), { code: 'CONFIGURATION_UNAVAILABLE', category: 'workspace_unconfigured' })
	assert.deepEqual(classifyBillingSummaryError({
		code: 'CONFIGURATION_UNAVAILABLE',
		message: 'Billing funding link requires owner reconciliation.',
	}), { code: 'CONFIGURATION_UNAVAILABLE', category: 'funding_link_owner_reconciliation' })
	assert.deepEqual(classifyBillingSummaryError({
		code: 'CONFIGURATION_UNAVAILABLE',
		message: 'Billing account is unavailable',
	}), { code: 'CONFIGURATION_UNAVAILABLE', category: 'account_inactive_or_missing' })
	assert.deepEqual(classifyBillingSummaryError({
		code: 'INTERNAL_ERROR',
		message: 'Billing request failed',
	}), { code: 'INTERNAL_ERROR', category: 'internal_error' })
})

test('collapses unknown messages and codes without returning source strings', () => {
	assert.deepEqual(classifyBillingSummaryError({
		code: 'UNRECOGNIZED_PRIVATE_CODE',
		message: 'workspace abc123 leaked detail',
	}), { code: 'UNKNOWN', category: 'other' })
	assert.deepEqual(classifyBillingSummaryError({
		code: 'CONFIGURATION_UNAVAILABLE',
		message: 'An existing owner billing account needs an explicit workspace link. workspace abc123',
	}), { code: 'CONFIGURATION_UNAVAILABLE', category: 'other' })
	assert.deepEqual(classifyBillingSummaryError(null), { code: 'UNKNOWN', category: 'other' })
})
