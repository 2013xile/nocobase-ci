import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const workflow = readFileSync(path.join(root, '.github/workflows/nocobase3-preview.yml'), 'utf8');
// The seven fields nocobase-bot sends to every workflow.
const forwardedInputs = ['request_id', 'event_name', 'head_sha', 'base_sha', 'target_branch', 'pr_number', 'skip_label'];

function job(id) {
  const start = workflow.indexOf(`\n  ${id}:\n`);
  assert.notEqual(start, -1, `job ${id}`);
  const next = workflow.slice(start + 1).search(/\n  [a-z][a-z0-9-]*:\n/u);
  return next === -1 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
}

const inputNames = (source) => [
  ...source
    .slice(source.indexOf('  workflow_dispatch:\n'), source.indexOf('\npermissions:\n'))
    .matchAll(/^      ([a-z_]+):$/gmu),
].map((match) => match[1]);

function step(name) {
  const source = job('preview');
  const start = source.indexOf(`      - name: ${name}\n`);
  assert.notEqual(start, -1, `step ${name}`);
  const end = source.indexOf('\n      - name: ', start + 1);
  return end === -1 ? source.slice(start) : source.slice(start, end);
}

// The step's `run: |` block, as the runner hands it to bash.
function script(name) {
  const lines = step(name).split('\n');
  const start = lines.indexOf('        run: |');
  assert.notEqual(start, -1, `run block of ${name}`);
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() && !line.startsWith('          ')) break;
    body.push(line.slice(10));
  }
  return body.join('\n');
}

const checkouts = (id) =>
  [...job(id).matchAll(/uses: \.\/\.github\/nocobase3\/checkout\n        with:\n          repository: (.+)\n          path: (.+)\n/gu)].map(
    (match) => match.slice(1),
  );

test('takes the forwarded fields and a source selector that names only nocobase', () => {
  assert.match(workflow, /^run-name: nocobase3-preview:\$\{\{ inputs\.request_id \}\}$/mu);
  assert.deepEqual(inputNames(workflow), ['source_repository', ...forwardedInputs]);
  assert.ok(workflow.includes('        options:\n          - nocobase\n        default: nocobase'));
});

test('has only the job nocobase-bot mirrors, for pull requests only', () => {
  const jobs = [...workflow.matchAll(/^  ([a-z][a-z0-9-]*):\n    name: (.+)$/gmu)].map((match) => match.slice(1));
  assert.deepEqual(jobs, [['preview', 'Preview']]);
  assert.match(job('preview'), /\n    if: \$\{\{ inputs\.event_name == 'pull_request' \}\}\n/u);
  assert.doesNotMatch(job('preview'), /\n    needs:/u);
  // NocoBase Studio left this repository for the private nocobase/studio, checked by studio-ci.yml.
  assert.doesNotMatch(workflow, /packages\/apps\/studio|studio-cli|Studio (preview|e2e|dist)|cli-reference|STUDIO_PATHS|needs\.scope/u);
});

test('checks out only the pull request head, never a merge, through the shared checkout action', () => {
  assert.deepEqual(checkouts('preview'), [['nocobase', 'nocobase3']]);
  assert.equal([...workflow.matchAll(/merge-pull-request: 'false'/gu)].length, 1);
  assert.match(job('preview'), /repository: nocobase\n          path: nocobase3\n          partial-history: 'true'\n/u);
  assert.doesNotMatch(workflow, /repository: studio\b|(?<!@)nocobase\/studio\b|vendor\/nocobase3/u);
});

test('previews the default template only for agent branches, and skips on the no-preview label', () => {
  const source = job('preview');
  assert.match(source, /\[ "\$SKIP_LABEL" = 'true' \]/u);
  assert.match(source, /grep -qx 'no-preview'/u);
  assert.match(source, /--jq \.head\.ref\)/u);
  assert.match(source, /grep -qE '\^agent\/PM-\[0-9\]\+\$'/u);
  assert.match(source, /git -C nocobase3 merge-base "\$BASE_SHA" "\$HEAD_SHA"/u);
  const gated = [...source.matchAll(/      - name: (.+)\n        (?:id: .+\n        )?if: (.+)\n/gu)];
  const afterGate = source.slice(source.indexOf('id: gate'));
  for (const step of [...afterGate.matchAll(/^      - name: (.+)$/gmu)].map((match) => match[1])) {
    const condition = gated.find(([, name]) => name === step)?.[2];
    assert.ok(condition?.includes('steps.gate.outputs.skip'), step);
  }
  // Studio's answer about the repository's preview build mode is a skip like the gate's, for every step after it.
  const afterStudio = source.slice(source.indexOf('id: studio'));
  const later = [...afterStudio.matchAll(/^      - name: (.+)$/gmu)].map((match) => match[1]);
  assert.deepEqual(later, ['Set up pnpm', 'Install dependencies', 'Build the deployment archive', 'Deploy', 'Report the failure']);
  for (const step of later) {
    const condition = gated.find(([, name]) => name === step)?.[2];
    assert.ok(condition?.includes("steps.studio.outputs.skip != 'true'"), step);
  }
  assert.match(step('Report the failure'), /if: \$\{\{ failure\(\) && steps\.gate\.outputs\.skip == 'false' && steps\.studio\.outputs\.skip != 'true' \}\}\n/u);
});

test('asks Studio before it installs or builds anything, reporting the build and then ensuring the App', () => {
  const source = job('preview');
  const order = ['Install the nb-studio CLI', "Report the build and ensure the pull request's App", 'Set up pnpm', 'Install dependencies', 'Build the deployment archive', 'Deploy'];
  const at = order.map((name) => source.indexOf(`      - name: ${name}\n`));
  assert.ok(at.every((index, i) => index !== -1 && (i === 0 || at[i - 1] < index)), order.join(' < '));
  // Reported first: an App made before the build is reported would not be checked against the build mode.
  const probe = script("Report the build and ensure the pull request's App");
  const report = probe.indexOf('nb-studio build status ');
  const ensure = probe.indexOf('nb-studio app ensure ');
  assert.ok(report !== -1 && ensure > report);
  assert.equal([...source.matchAll(/nb-studio app ensure /gu)].length, 1);
  for (const call of probe.split('\n').filter((line) => line.startsWith('nb-studio '))) {
    assert.match(call, / --json > "\$answer" \|\| refused \$\?$/u, call);
  }
  assert.match(step("Report the build and ensure the pull request's App"), /\n        id: studio\n        if: \$\{\{ steps\.gate\.outputs\.skip != 'true' \}\}\n/u);
  assert.equal(spawnSync('bash', ['-n'], { input: probe, encoding: 'utf8' }).status, 0);
});

const hasJq = spawnSync('jq', ['--version']).status === 0;

test('skips only when Studio refuses CI as a publisher of the repository\'s previews', { skip: !hasJq && 'jq is not installed' }, () => {
  const probe = script("Report the build and ensure the pull request's App");
  const answer = (ok, body) => JSON.stringify({ schemaVersion: 1, ok, command: 'x', status: ok ? 'success' : 'failure', ...body, warnings: [] });
  const refusal = (code, httpStatus) => answer(false, { error: { code, message: 'Refused.', suggestions: [], details: { httpStatus } } });
  const mismatch = [6, refusal('PREVIEW_SOURCE_MISMATCH', 409)];
  const ok = (message) => [0, answer(true, { result: { data: {}, meta: { message } } })];
  const run = (calls) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'nocobase3-preview-'));
    try {
      const bin = path.join(dir, 'bin');
      mkdirSync(bin);
      // A stand-in for the CLI: the n-th call answers the n-th of `calls`, and every call is logged.
      writeFileSync(
        path.join(bin, 'nb-studio'),
        [
          '#!/usr/bin/env bash',
          'echo "$*" >> "$FAKE/calls"',
          'n=$(wc -l < "$FAKE/calls")',
          'cat "$FAKE/answer-$n"',
          'exit "$(cat "$FAKE/status-$n")"',
        ].join('\n'),
      );
      chmodSync(path.join(bin, 'nb-studio'), 0o755);
      calls.forEach(([status, output], i) => {
        writeFileSync(path.join(dir, `status-${i + 1}`), String(status));
        writeFileSync(path.join(dir, `answer-${i + 1}`), output);
      });
      for (const file of ['output', 'summary', 'calls']) writeFileSync(path.join(dir, file), '');
      const result = spawnSync('bash', ['-e', '-c', probe], {
        encoding: 'utf8',
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          FAKE: dir,
          RUNNER_TEMP: dir,
          GITHUB_OUTPUT: path.join(dir, 'output'),
          GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
          APP_ID: 'nocobase-v3-pr-1',
          ENVIRONMENT: 'preview',
          REPOSITORY: 'nocobase/nocobase',
          HEAD_SHA: 'a'.repeat(40),
          LOGS: 'https://example.test/runs/1',
        },
      });
      const read = (file) => readFileSync(path.join(dir, file), 'utf8');
      return { status: result.status, stdout: result.stdout, output: read('output'), summary: read('summary'), calls: read('calls').split('\n').filter(Boolean) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  // The App exists: `build status` is refused.
  let result = run([mismatch]);
  assert.equal(result.status, 0);
  assert.equal(result.output, 'skip=true\n');
  assert.match(result.summary, /^### Preview skipped\n.*`PREVIEW_SOURCE_MISMATCH`.*Agent build/u);
  assert.deepEqual(result.calls.map((call) => call.split(' --')[0]), ['build status']);

  // A new App: the build is recorded, and `app ensure` is refused before it makes the App.
  result = run([ok('Build reported.'), mismatch]);
  assert.equal(result.status, 0);
  assert.equal(result.output, 'skip=true\n');
  assert.deepEqual(result.calls.map((call) => call.split(' --')[0]), ['build status', 'app ensure nocobase-v3-pr-1']);

  // CI build: both pass, and the job goes on to build.
  result = run([ok('Build reported.'), ok('Created nocobase-v3-pr-1 in preview.')]);
  assert.equal(result.status, 0);
  assert.equal(result.output, 'skip=false\n');
  assert.equal(result.summary, '');
  assert.match(result.stdout, /Build reported\.\nCreated nocobase-v3-pr-1 in preview\.\n/u);
  for (const call of result.calls) assert.match(call, / --json$/u);

  // Any other refusal, a mismatch under another exit code, or an answer that is not JSON fails as before.
  for (const calls of [
    [[6, refusal('APP_IN_OTHER_ENVIRONMENT', 409)]],
    [ok('Build reported.'), [6, refusal('REQUEST_PENDING', 409)]],
    [[3, refusal('PREVIEW_SOURCE_MISMATCH', 403)]],
    [[2, refusal('NETWORK_ERROR', 0)]],
    [[3, refusal('UNAUTHORIZED', 401)]],
    [[6, 'Error: PREVIEW_SOURCE_MISMATCH: This publisher does not match the repository’s preview build mode.']],
    [[6, '']],
  ]) {
    result = run(calls);
    assert.equal(result.status, calls.at(-1)[0], calls.at(-1)[1]);
    assert.equal(result.output, '');
    assert.equal(result.summary, '');
  }
});

test('builds the default template with the repository pnpm', () => {
  assert.match(workflow, /TEMPLATE: packages\/templates\/app-template-default\n/u);
  assert.doesNotMatch(workflow, /^\s+version: /mu);
  assert.match(workflow, /working-directory: nocobase3\/\$\{\{ env\.TEMPLATE \}\}\n        run: pnpm build --target linux-x64 --tar\n/u);
  assert.match(workflow, /--file "nocobase3\/\$TEMPLATE\/storage\/exports\/dist\.tar\.gz"/u);
});

test('gives its own Studio key only to the steps that call Studio', () => {
  assert.doesNotMatch(workflow, /NB_STUDIO_API_KEY_NOCOBASE3/u);
  assert.doesNotMatch(workflow, /secrets\.NB_STUDIO_API_KEY\b(?!_NOCOBASE_V3)/u);
  assert.doesNotMatch(workflow, /^ {6}NB_STUDIO_API_KEY:/mu);
  // A job's last step ends where the next job begins.
  const steps = workflow
    .split(/\n(?=      - name: )/u)
    .slice(1)
    .map((step) => step.split(/\n\n {2}(?=[#a-z])/u)[0]);
  for (const step of steps) {
    const name = step.match(/- name: (.+)/u)[1];
    const usesKey = step.includes('secrets.NB_STUDIO_API_KEY_NOCOBASE_V3');
    const callsStudio = /nb-studio [a-z]|NB_STUDIO_SERVER/u.test(step.slice(step.indexOf('run:') === -1 ? step.length : step.indexOf('run:')));
    assert.equal(usesKey, callsStudio, name);
  }
  assert.doesNotMatch(workflow, /actions\/cache|^\s+cache:/mu);
});

test('uploads nothing', () => {
  assert.doesNotMatch(workflow, /actions\/upload-artifact/u);
});

test('names the repository and the commit in every call to Studio', () => {
  const calls = [...workflow.matchAll(/^ +(?:run: )?(nb-studio (?:build|app|deploy) .+)$/gmu)].map((match) => match[1]);
  assert.equal(calls.length, 4);
  for (const call of calls) assert.match(call, /--repository "\$REPOSITORY"/u, call);
  for (const call of calls.filter((call) => !call.startsWith('nb-studio app ensure'))) {
    assert.match(call, /--sha "\$HEAD_SHA"/u, call);
  }
  assert.ok(workflow.includes('APP_ID: nocobase-v3-pr-${{ inputs.pr_number }}\n'));
  assert.match(workflow, /ENVIRONMENT: preview/u);
});

test('sets up Node.js before installing the nb-studio CLI, which carries no Node.js of its own', () => {
  const source = job('preview');
  const node = source.indexOf('      - name: Set up Node.js\n');
  const cli = source.indexOf('      - name: Install the nb-studio CLI\n');
  assert.ok(node !== -1 && cli !== -1 && node < cli);
});
