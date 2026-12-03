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
  'Build',
  'Test (${{ matrix.name }})',
  'Test',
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

const jobSource = (id) => {
  const start = workflow.indexOf(`\n  ${id}:\n`);
  assert.notEqual(start, -1, `expected the ${id} job`);
  const next = workflow.slice(start + 1).search(/\n(?:  #.*\n)*  [a-z][a-z0-9-]*:\n/u);
  return next === -1 ? workflow.slice(start + 1) : workflow.slice(start + 1, start + 1 + next + 1);
};

test('splits Test into the parts nocobase-bot lists, each set up as the other validation jobs are', () => {
  const validation = jobSource('validation');
  const parts = jobSource('test-part');
  assert.doesNotMatch(validation, /^          - name: Test$/mu);
  assert.doesNotMatch(validation, /script: test$/mu);
  assert.match(parts, /^    name: Test \(\$\{\{ matrix\.name \}\}\)$/mu);
  assert.match(parts, /^    strategy:\n      fail-fast: false\n      matrix:\n        name: \[packages, enterprise 1\/2, enterprise 2\/2\]$/mu);
  // The job names nocobase-bot lists as the parts of Test (PRO_TEST_PART_JOB_NAMES).
  const names = parts.match(/^        name: \[(.+)\]$/mu)[1].split(', ').map((name) => `Test (${name})`);
  assert.deepEqual(names, ['Test (packages)', 'Test (enterprise 1/2)', 'Test (enterprise 2/2)']);
  assert.doesNotMatch(parts, /^    (?:needs|if|permissions|env):/mu);

  // The same runner, timeout, checkout, pnpm, Node.js and frozen install as the validation job the Test entry ran in.
  const setup = (source) => source.slice(source.indexOf('    runs-on:'), source.indexOf('    strategy:')) +
    source.slice(source.indexOf('    steps:\n'), source.indexOf('      - name: Install dependencies\n')) +
    source.slice(source.indexOf('      - name: Install dependencies\n')).match(/^      - name: Install dependencies\n(?:        .+\n)+/mu)[0];
  assert.equal(setup(parts), setup(validation));
  assert.match(setup(parts), /run: pnpm install --frozen-lockfile\n$/u);
});

const testStep = (() => {
  const block = jobSource('test-part').match(/^          set -euo pipefail\n[\s\S]*?^          esac$/mu);
  assert.ok(block, 'expected the Test step of the split jobs');
  return block[0].replace(/^ {10}/gmu, '');
})();

const runPart = (dir, part) => {
  const script = `pnpm() { printf 'pnpm %s\\n' "$*"; }\n${testStep}`;
  try {
    const stdout = execFileSync('bash', ['-c', script], { cwd: dir, encoding: 'utf8', env: { ...process.env, PART: part } });
    return { status: 0, stdout };
  } catch (error) {
    return { status: error.status, stdout: error.stdout };
  }
};

const withScripts = (t, scripts) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pro-test-part-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts }));
  return dir;
};

test('runs each part of Test with the Pro scripts that split the suite', (t) => {
  const dir = withScripts(t, { test: 'x', 'test:packages': 'x', 'test:enterprise': 'x' });
  assert.deepEqual(runPart(dir, 'packages'), { status: 0, stdout: 'pnpm test:packages\n' });
  assert.deepEqual(runPart(dir, 'enterprise 1/2'), { status: 0, stdout: 'pnpm test:enterprise --shard=1/2\n' });
  assert.deepEqual(runPart(dir, 'enterprise 2/2'), { status: 0, stdout: 'pnpm test:enterprise --shard=2/2\n' });
  assert.equal(runPart(dir, 'enterprise 3/3').status, 1);
  assert.equal(runPart(dir, 'Test').status, 1);
});

test('runs the whole suite in Test (packages) for a Pro commit without the split scripts, and passes the enterprise parts', (t) => {
  const dir = withScripts(t, { test: 'x' });
  const packages = runPart(dir, 'packages');
  assert.equal(packages.status, 0);
  assert.match(packages.stdout, /^::notice::.+\npnpm test\n$/u);
  for (const part of ['enterprise 1/2', 'enterprise 2/2']) {
    const result = runPart(dir, part);
    assert.equal(result.status, 0, part);
    assert.match(result.stdout, /^::notice::No test:enterprise script.+\n$/u, part);
    assert.doesNotMatch(result.stdout, /^pnpm /mu, part);
  }
});

test('fails an enterprise part when test:packages leaves the enterprise template out but nothing tests it', (t) => {
  const dir = withScripts(t, { test: 'x', 'test:packages': 'x' });
  assert.equal(runPart(dir, 'packages').stdout, 'pnpm test:packages\n');
  const result = runPart(dir, 'enterprise 1/2');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^::error::/u);
});

test('reports Test from every part, and gates quality on it', () => {
  const summary = jobSource('test');
  assert.match(summary, /^    name: Test\n    needs: test-part\n    if: \$\{\{ always\(\) \}\}\n/mu);
  assert.match(summary, /RESULT: \$\{\{ needs\.test-part\.result \}\}/u);
  assert.match(summary, /if \[\[ "\$RESULT" != 'success' \]\]; then\n.+\n {12}exit 1\n/u);
  assert.doesNotMatch(summary, /uses:|checkout/u);
  const quality = jobSource('quality');
  assert.match(quality, /^    if: \$\{\{ always\(\) \}\}$/mu);
  assert.match(quality, /^      - validation\n      - test\n/mu);
  assert.match(quality, /TEST_RESULT: \$\{\{ needs\.test\.result \}\}/u);
  assert.match(quality, /"\$TEST_RESULT" != 'success'/u);
  assert.match(quality, /"\$VALIDATION_RESULT" != 'success'/u);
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
