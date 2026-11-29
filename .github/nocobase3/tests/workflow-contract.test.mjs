import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const workflowPath = path.join(root, '.github/workflows/nocobase3-pro-ci.yml');
const checkoutPath = path.join(root, '.github/nocobase3/checkout/action.yml');
const smokePath = path.join(root, '.github/nocobase3/verify-create-app/action.yml');
const workflow = readFileSync(workflowPath, 'utf8');
const checkout = readFileSync(checkoutPath, 'utf8');
const smoke = readFileSync(smokePath, 'utf8');

test('selects the root linter from the Pro checkout', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pro-root-lint-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const block = workflow.match(/^          if \(\(\$\{#root_files\[@\]\}\)\); then\n[\s\S]*?^          fi$/mu);
  assert.ok(block, 'expected the changed root files step');
  const script = `pnpm() { printf '%s\\n' "$@"; }; root_files=("file with spaces.ts");\n${block[0]}`;
  const args = () => execFileSync('bash', ['-eu', '-c', script], { cwd: dir, encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(args(), ['exec', 'eslint', '--no-warn-ignored', '--max-warnings', '0', '--', 'file with spaces.ts']);
  writeFileSync(path.join(dir, 'oxlint.config.ts'), '');
  assert.deepEqual(args(), [
    'exec', 'oxlint', '--disable-nested-config', '--type-aware', '--deny-warnings',
    '--no-error-on-unmatched-pattern', '--', 'file with spaces.ts',
  ]);
});

const expectedInputs = [
  'request_id',
  'event_name',
  'head_sha',
  'base_sha',
  'target_branch',
  'pr_number',
  'skip_label',
];

const expectedJobs = [
  'Submodule and catalog',
  'Changed files',
  'Typecheck',
  'Test',
  'Build',
  'Pro plugins on OSS Default installation smoke test',
  'Select Pro DB integration',
  'Pro DB integration (${{ matrix.name }})',
  'Pro DB integration',
  'quality',
  'Validate and advise',
  'Reject prerelease state',
  'PR description',
];

test('keeps the workflow dispatch and run-name contract', () => {
  assert.match(workflow, /^run-name: pro-ci:\$\{\{ inputs\.request_id \}\}$/mu);

  const dispatchStart = workflow.indexOf('  workflow_dispatch:\n');
  const permissionsStart = workflow.indexOf('\npermissions:\n');
  assert.notEqual(dispatchStart, -1);
  assert.notEqual(permissionsStart, -1);
  const dispatch = workflow.slice(dispatchStart, permissionsStart);
  const inputs = [...dispatch.matchAll(/^      ([a-z_]+):$/gmu)].map((match) => match[1]);
  assert.deepEqual(inputs, expectedInputs);

  for (const input of expectedInputs) {
    assert.match(
      dispatch,
      new RegExp(`^      ${input}:\\n(?:        .+\\n)+?        required: true\\n        type: string$`, 'mu'),
    );
  }
});

test('keeps the check job names and branch conditions', () => {
  const jobs = [...workflow.matchAll(/^  ([a-z][a-z0-9-]*):\n    name: (.+)$/gmu)];
  const matrixNames = [...workflow.matchAll(/^          - name: (Typecheck|Test|Build)$/gmu)].map(
    (match) => match[1],
  );
  const names = jobs.flatMap(([, , name]) => (name === '${{ matrix.name }}' ? matrixNames : name));
  assert.deepEqual(names, expectedJobs);
  assert.match(
    workflow,
    /name: Validate and advise\n    if: \$\{\{ inputs\.event_name == 'pull_request' && \(inputs\.target_branch == 'main' \|\| inputs\.target_branch == 'develop'\) \}\}/u,
  );
  assert.match(
    workflow,
    /name: Reject prerelease state\n    if: \$\{\{ inputs\.event_name == 'pull_request' && inputs\.target_branch == 'main' \}\}/u,
  );
  assert.match(
    workflow,
    /name: PR description\n    if: \$\{\{ inputs\.event_name == 'pull_request' && \(inputs\.target_branch == 'main' \|\| inputs\.target_branch == 'develop'\) \}\}/u,
  );
});

test('runs each Pro database integration suite in its own job and gates quality on their summary', () => {
  assert.match(
    workflow,
    /name: Pro DB integration \(\$\{\{ matrix\.name \}\}\)\n    needs: pro-db-plan\n    if: \$\{\{ needs\.pro-db-plan\.outputs\.should_run == 'true' \}\}/u,
  );
  const matrix = workflow.slice(workflow.indexOf('  pro-db-integration:\n'), workflow.indexOf('  pro-db-integration-summary:\n'));
  const rows = [...matrix.matchAll(/          - database: (\S+)\n            name: (.+)(?:\n            oceanbase_image: (\S+))?/gu)]
    .map(([, database, name, image]) => ({ database, name, image }));
  assert.deepEqual(rows, [
    { database: 'kingbase', name: 'kingbase', image: undefined },
    { database: 'dameng', name: 'dameng', image: undefined },
    { database: 'oceanbase', name: 'oceanbase', image: 'oceanbase/oceanbase-ce:4.4.2.1-101000022026050611' },
    { database: 'oceanbase', name: 'oceanbase 4.3.5.6', image: 'oceanbase/oceanbase-ce:4.3.5.6-106000012026040916' },
    { database: 'oceanbase', name: 'oceanbase 4.2.5.5', image: 'oceanbase/oceanbase-ce:4.2.5.5-105000032025071717' },
  ]);
  assert.match(matrix, /OCEANBASE_IMAGE: \$\{\{ matrix\.oceanbase_image \}\}/u);
  assert.match(workflow, /run: pnpm --filter @nocobase\/db-\$\{\{ matrix\.database \}\} test:integration/u);
  assert.match(workflow, /name: Pro DB integration\n    if: \$\{\{ always\(\) \}\}\n    needs:\n      - pro-db-plan\n      - pro-db-integration\n/u);
  const quality = workflow.slice(workflow.indexOf('  quality:\n'), workflow.indexOf('  changeset-check:\n'));
  assert.match(quality, /^      - pro-db-integration-summary$/mu);
  assert.match(quality, /"\$PRO_DB_RESULT" != 'success'/u);
});

test('keeps source access read-only and revokes the token before source code runs', () => {
  assert.match(checkout, /  repository:\n    description: .+\n    default: nocobase3-pro\n/u);
  assert.match(checkout, /repositories: \$\{\{ inputs\.repository \}\}/u);
  assert.match(checkout, /repository: nocobase\/\$\{\{ inputs\.repository \}\}/u);
  // The only repository the workflow names itself is the public nocobase/nocobase, for the PR description check's
  // script; every Pro source checkout goes through the checkout action.
  const prDescription = workflow.slice(workflow.indexOf('  pr-description:\n'));
  assert.deepEqual(
    [...workflow.matchAll(/^\s+repository: (.+)$/gmu)].map((match) => match[1]),
    ['nocobase/nocobase'],
  );
  assert.match(prDescription, /^\s+repository: nocobase\/nocobase$/mu);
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

  // The PR description check's token reads only nocobase3-pro's pull requests, and is revoked before the check runs.
  assert.match(
    prDescription,
    /repositories: nocobase3-pro\n          permission-pull-requests: read\n          skip-token-revoke: true/u,
  );
  assert.doesNotMatch(prDescription, /permission-contents/u);
  assert.ok(
    prDescription.indexOf('- name: Revoke the pull request read token') <
      prDescription.indexOf('- name: Check the pull request description'),
  );

  const firstSourceCommand = workflow.indexOf('      - name: Set up Node.js');
  assert.ok(firstSourceCommand > workflow.indexOf('uses: ./.github/nocobase3/checkout'));
  assert.doesNotMatch(workflow, /NPM_TOKEN|FEISHU|deploy/u);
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

test('does not cache or upload source, packages, logs, or diagnostics', () => {
  const ciSource = `${workflow}\n${checkout}\n${smoke}`;
  assert.doesNotMatch(ciSource, /actions\/(?:upload|download)-artifact/u);
  assert.doesNotMatch(ciSource, /actions\/cache|^\s+cache:/mu);
});
