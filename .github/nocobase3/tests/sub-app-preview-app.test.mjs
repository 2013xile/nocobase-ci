import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPreviewApp } from '../sub-app-preview-app.mjs';

test('updates an existing legacy Preview without creating another app', () => {
  assert.equal(selectPreviewApp('12', (id) => {
    assert.equal(id, 'multi-tenant-sub-app-pr-12');
    return { ok: true };
  }), 'multi-tenant-sub-app-pr-12');
});

test('uses the new prefix only when the legacy app does not exist', () => {
  assert.equal(selectPreviewApp('95', () => ({ ok: false, error: { code: 'NOT_FOUND' } })), 'finder-smart-lab-pr-95');
  assert.equal(selectPreviewApp('95', () => ({ ok: false, error: { details: { httpStatus: 404 } } })), 'finder-smart-lab-pr-95');
});

test('does not mistake denied access or an outage for a missing app', () => {
  for (const code of ['FORBIDDEN', 'UNAUTHORIZED', 'NETWORK_ERROR'])
    assert.throws(() => selectPreviewApp('12', () => ({ ok: false, error: { code } })), /refusing to create a duplicate/u);
  assert.throws(() => selectPreviewApp('../12', () => ({ ok: true })), /Invalid PR/u);
});
