import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const checkout = readFileSync(path.join(root, '.github/nocobase3/checkout/action.yml'), 'utf8');

test('keeps source access read-only and revokes the token once the snapshot is ready', () => {
  assert.match(checkout, /  repository:\n    description: .+\n    default: nocobase3-pro\n/u);
  assert.match(checkout, /repositories: \$\{\{ inputs\.repository \}\}/u);
  assert.match(checkout, /repository: nocobase\/\$\{\{ inputs\.repository \}\}/u);
  assert.match(checkout, /permission-contents: read/u);
  assert.match(checkout, /persist-credentials: false/u);
  assert.match(checkout, /skip-token-revoke: true/u);

  const prepare = checkout.indexOf('    - name: Prepare the immutable source snapshot');
  const revoke = checkout.indexOf('    - name: Revoke the source token');
  assert.ok(prepare >= 0 && revoke > prepare);
  assert.match(
    checkout.slice(revoke),
    /if: \$\{\{ always\(\) && steps\.app-token\.outputs\.token != '' \}\}/u,
  );
});

test('fetches only the fixed commits\' history, without blobs, when asked for partial history', () => {
  assert.match(checkout, /fetch-depth: \$\{\{ inputs\.partial-history == 'true' && 1 \|\| 0 \}\}/u);
  const fetch = checkout.slice(checkout.indexOf('    - name: Fetch the history of the fixed commits'));
  assert.match(fetch, /^      if: \$\{\{ inputs\.partial-history == 'true' \}\}$/mu);
  assert.match(fetch, /fetch --quiet --no-tags --filter=blob:none --unshallow origin "\$\{commits\[@\]\}"/u);
  assert.ok(
    checkout.indexOf('    - name: Fetch the history of the fixed commits') <
      checkout.indexOf('    - name: Prepare the immutable source snapshot'),
  );
});

test('does not cache or upload source', () => {
  assert.doesNotMatch(checkout, /actions\/(?:upload|download)-artifact|actions\/cache|^\s+cache:/mu);
});
