import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const workflow = readFileSync(path.join(root, '.github/workflows/nocobase3-pro-preview.yml'), 'utf8');

function job(id) {
  const start = workflow.indexOf(`\n  ${id}:\n`);
  assert.notEqual(start, -1, `job ${id}`);
  const next = workflow.slice(start + 1).search(/\n  [a-z][a-z0-9-]*:\n/u);
  return next === -1 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
}

function step(name) {
  const source = job('preview');
  const start = source.indexOf(`      - name: ${name}\n`);
  assert.notEqual(start, -1, `step ${name}`);
  const end = source.indexOf('\n      - name: ', start + 1);
  return end === -1 ? source.slice(start) : source.slice(start, end);
}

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

test('asks Studio before building and gates failure reporting when Studio skips by build mode', () => {
  const probe = script('Report build and ask Studio whether to deploy');
  const report = probe.indexOf('nb-studio build status ');
  const ensure = probe.indexOf('nb-studio app ensure ');
  assert.ok(report !== -1 && ensure > report);
  for (const call of probe.split('\n').filter((line) => line.startsWith('nb-studio '))) {
    assert.match(call, / --json > "\$answer" \|\| refused \$\?$/u, call);
  }
  assert.match(
    step('Report failure'),
    /if: failure\(\) && steps\.cli\.outcome == 'success' && steps\.ensure\.outputs\.skip != 'true'\n/u,
  );
  assert.equal(spawnSync('bash', ['-n'], { input: probe, encoding: 'utf8' }).status, 0);
});

const hasJq = spawnSync('jq', ['--version']).status === 0;

test(
  "skips only when Studio refuses CI as a publisher of the repository's previews",
  { skip: !hasJq && 'jq is not installed' },
  () => {
    const probe = script('Report build and ask Studio whether to deploy');
    const answer = (ok, body) =>
      JSON.stringify({ schemaVersion: 1, ok, command: 'x', status: ok ? 'success' : 'failure', ...body, warnings: [] });
    const refusal = (code, httpStatus) =>
      answer(false, { error: { code, message: 'Refused.', suggestions: [], details: { httpStatus } } });
    const mismatch = [6, refusal('PREVIEW_SOURCE_MISMATCH', 409)];
    const ok = (message, data = {}) => [0, answer(true, { result: { data, meta: { message } } })];

    const run = (calls, { changedFiles = ['packages/plugins/a/src/index.ts'], labeled = 'false' } = {}) => {
      const dir = mkdtempSync(path.join(tmpdir(), 'nocobase3-pro-preview-'));
      try {
        const bin = path.join(dir, 'bin');
        mkdirSync(bin);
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
        writeFileSync(
          path.join(bin, 'git'),
          ['#!/usr/bin/env bash', 'printf "%s\\0" $FAKE_CHANGED_FILES'].join('\n'),
        );
        chmodSync(path.join(bin, 'git'), 0o755);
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
            FAKE_CHANGED_FILES: changedFiles.join(' '),
            RUNNER_TEMP: dir,
            GITHUB_OUTPUT: path.join(dir, 'output'),
            GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
            APP_ID: 'nocobase3-pro-pr-274',
            REPOSITORY: 'nocobase/nocobase3-pro',
            HEAD_SHA: 'a'.repeat(40),
            BASE_SHA: 'b'.repeat(40),
            LABELED: labeled,
            LOGS: 'https://example.test/runs/1',
          },
        });
        const read = (file) => readFileSync(path.join(dir, file), 'utf8');
        return {
          status: result.status,
          stdout: result.stdout,
          output: read('output'),
          summary: read('summary'),
          calls: read('calls').split('\n').filter(Boolean),
        };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    // The App exists or build status checks mode: `build status` is refused with PREVIEW_SOURCE_MISMATCH.
    let result = run([mismatch]);
    assert.equal(result.status, 0);
    assert.equal(result.output, 'skip=true\nbuild=false\n');
    assert.match(result.summary, /^### Preview skipped\n.*`PREVIEW_SOURCE_MISMATCH`.*Agent build/u);
    assert.deepEqual(
      result.calls.map((call) => call.split(' --')[0]),
      ['build status'],
    );

    // A new App: `build status` succeeds and `app ensure` is refused with PREVIEW_SOURCE_MISMATCH.
    result = run([ok('Build reported.'), mismatch]);
    assert.equal(result.status, 0);
    assert.equal(result.output, 'skip=true\nbuild=false\n');
    assert.deepEqual(
      result.calls.map((call) => call.split(' --')[0]),
      ['build status', 'app ensure nocobase3-pro-pr-274'],
    );

    // CI build mode: both pass, preview is needed.
    result = run([ok('Build reported.'), ok('Created nocobase3-pro-pr-274 in preview.')]);
    assert.equal(result.status, 0);
    assert.equal(result.output, 'skip=false\nbuild=true\n');
    assert.equal(result.summary, '');
    assert.match(result.stdout, /Build reported\.\nCreated nocobase3-pro-pr-274 in preview\.\n/u);

    // CI build mode: Studio marks previewSkipped (e.g. notRequired or unchanged).
    result = run([ok('Build reported.'), ok('Skipped.', { previewSkipped: 'notRequired' })], {
      changedFiles: ['README.md'],
      labeled: 'true',
    });
    assert.equal(result.status, 0);
    assert.equal(result.output, 'skip=false\nbuild=false\n');
    assert.match(result.calls[1], /--can-skip --labeled-no-preview --unchanged --json$/u);

    // Any other refusal, a mismatch under another exit code, or non-JSON output fails as before.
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
  },
);
