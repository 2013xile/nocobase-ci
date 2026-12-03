# Multi-tenant child CI (pending rollout)

This is a child-only integration for private `nocobase/finder-smart-lab`.
It does not change Studio, Pro, platform or other repository workflows, shared pool
health, deployment infrastructure, timeout policy or organization budget.

## Contract and readiness

- Quality: `finder-smart-lab-quality.yml`, run prefix `finder-smart-lab-quality`,
  source/annotation directory `sub-app`, main PRs and pushes.
- Quality targets: only `chenos/nocobase-ci` and `cgyrock/nocobase-ci`;
  initial placement, rerequests and refused-dispatch reroutes fail closed outside them.
  Existing requests remain bound to their saved target/client for polling/cancel.
- Preview: `finder-smart-lab-preview.yml` in `2013xile/nocobase-ci` only.
  Independent lane, `finder-smart-lab-pr-<number>`, environment `preview`.
- Five quality Checks: Lint, Typecheck, Node tests, Client tests, Build; Preview
  is a separate sixth Check. Check App is `nocobase` (`979192`).
- Node 24, manifest-selected pnpm, frozen install, enabled postinstall and existing
  app-cli patch. Internal package checks are not optional; root tests reject no tests.
- Child source endpoint: `/api/ci/multi-tenant-sub-source-token`, audience
  `nocobase-bot`, contents-read only for the child repository. It requires the exact
  child quality workflow on main, a real active request and actual run/job/attempt.
  Platform/Studio grants cannot mint child source, or vice versa.
- Source tokens are revoked before source code executes; cleanup handles failures
  and cancellation. No arbitrary repository/path/workflow is accepted.
- Fixed CI alone references `FINDER_SMART_LAB_NB_STUDIO_API_KEY`; never reuse,
  overwrite or distribute Studio/platform Keys. Package credentials are temporary
  and mode-restricted. Do not put Studio credentials into either quality copy.

## Preview and artifact safety

The initial gate evaluates one newest Bot quality request of the exact head.
It refuses failed/skipped/incomplete checks and another Check App. PR/head/main/
same-repository/no-preview state is live-read, including after building; a different
quality request after the first gate cannot authorize deployment of the staged build.

Ubuntu installs/builds directly, as the existing platform runner-native workflow.
Trusted helpers come from this CI repository, never from the application checkout.
Do not copy Studio's runtime-change skip logic: pure CI/docs acceptance PRs also
need Preview. Explicit source repository and head SHA reach every Studio report/deploy.

The complete gate is `bash .github/nocobase3/check-sub-app-archive.sh sub-app`:
trusted static safety validation, then
`pnpm run check:portal-archive storage/exports/dist.tar.gz` in the exact source
checkout, then another safety validation and comparison of the metadata and SHA256.
Missing or failing project commands and changed archives fail the job. There is
no optional execution, downloaded checker, fallback schema or archived code import.

The Python verifier reads complete tar/gzip without extraction. It owns source
name/version (only `@nocobase/finder-smart-lab`, with equal source/archive versions),
tenant protocol, Linux x64/glibc/Node 24, required deployment files, dependency
structure and package identity. Present installed/vendor copies must
agree on opaque package metadata; CI does not interpret its plugin fields. Vendored
dependencies use `file:vendor/<dependency-name>` (an optional `./` is accepted),
matching the build and project checker. Alternate vendor aliases fail closed so
they cannot hide a package from the project checker. Missing optional dependencies
are allowed; missing required manifests and malformed package metadata are not.
The summary reports present `dependencies`, not a purported portal count.

The project owns the locked framework parser, registered portal inventory,
root/dependency correspondence, duplicate keys, declaration consistency and the
actual files promised by published exports. It scans direct and packaged optional
dependencies, including both copies, and rejects unregistered portals. CI does
not maintain a second portal schema, icon list, export-condition resolver or fixed
set of portal names. Zero-portal builds still run the project command.

Main's browser/CLI business upload receiver is separate from Studio Preview's
upload receiver; neither replaces this mandatory source-project check.

Symlinks, unsafe hardlinks, escapes, special files, duplicate entries and runtime state are rejected. Quality discards the archive; Preview rebuilds and stages outside source, then uploads directly. No public Artifact or application cache.

Public CI logs still have exposure risk. Step env is not a filesystem sandbox:
build code and Studio CLI state share runner storage. The user accepted this existing
runner-native boundary; do not claim isolation or add another container architecture.
Cleanup cannot promise execution after a VM is forcibly killed.

## Project-check rollout

1. Land the project command, script and tests on the child's main first. PR #65
   supplied them at `bc4ec2f7168f505687b11fdf2fd7ba3c9a727e37`. Verify the actual
   main merge with scoped tests, a real Linux archive and negative variants;
   an earlier PR-head artifact does not verify the merge.
2. Review the CI change in the authoritative `chenos/nocobase-ci` and fixed
   Preview `2013xile/nocobase-ci`. After approval, merge and fast-forward only
   the approved quality copy `cgyrock/nocobase-ci`; never force-push or expand
   the pool. Check the executed commits and keep shared helpers byte-identical.
3. Affected source PRs merge current main normally and trigger new Bot requests.
   Do not cherry-pick the checker into a maintained PR list, fetch it from another
   branch at runtime, or skip it for old heads. Old heads fail the mandatory command.
4. Record source and workflow SHAs, quality/Preview runs, archive digest and actual
   deployment SHA separately. Known business PRs are acceptance samples, not an
   allowlist. Do not merge business PRs, promote a Draft or reset Preview data.

The schema/export negative tests now belong to the project's
`portal-package-declaration.test.ts` and `portal-archive.test.ts`. CI keeps generic
safety negatives and process-level tests for invocation, nonzero exits and archive
mutation. A process double passing is not proof of the product parser or a live
deployment. General-purpose Pro receive-path gaps remain separate work.

## Rollout: do not merge/deploy a half-configured Bot

These PRs are preparatory, not proof of live acceptance. As audited, child workflows
were absent from main, Bot child App permissions were unverified, and each executor's
private-package reads were untested. Child Studio settings still used `agent`, with
no CI Key/reported App or dedicated fixed-CI Secret. Secret metadata or an operator's
clone/push privilege is not installation/package access evidence.

1. Review external workflow/helper PRs, merge by a person, and normally fast-forward
   synchronize only the two approved quality copies. No force push or other pools.
2. Verify source Bot App contents/PR read and Checks write, fixed-CI App contents/PR/
   Checks read, and package reads independently for all three executors.
3. Verify Studio's own Git connection and source commit, then change only child
   resource `398595238920199` Checks source to `host`. Generate its repository-scoped
   CI Key via supported `nb-studio build ci setup`, consuming the one-time secret
   directly in a checked memory pipe to fixed CI's child-only Secret. No plaintext
   files/logs/chat, no rotation of another consumer, no shared connection change.
4. Obtain separate human approval for Bot main merge/deployment (may auto-deploy).
5. Dispatch via a fresh source PR event/Bot request. New workflow definitions are not
   proven by native rerun of an old run. Keep acceptance PR open; no auto-merge.
6. Record source SHA, request UUIDs, workflow commit/target, Check App, actual test
   file/test counts and skips, archive metadata/hash, Studio build/upload request,
   Release, deployment/runtime URL and real authorized browser/API verification.
7. Update/supersede/cancel need real evidence. Close cleanup deletes data and needs
   a separately approved disposable PR. Never close the acceptance PR as a shortcut.

Main's legacy finder-smartlab compatibility, SSO, license/admission, wildcard roles,
business/schema/migrations and shared Preview/timeout/proxy configuration are out of
scope. The historical platform upload 408 has no established child implication or
diagnosed cause. Keep child failures' own build/request/head/time/stage; no repeated
upload guesses or changes to the independent platform debugging work.

## Scoped checks

Bot: affected forwarding, source token, pool and request tests plus TypeScript.
Quality/Preview: child workflow/input/gate/archive fixtures, affected existing platform
contracts and shared helper consumers. Use actionlint for the two new workflows;
shell scripts are syntax checked without executing source or deployment.

Real application quality, Linux archive build, independent package access, source App
capabilities, upload, Release, runtime and destructive cleanup remain unverified until
the approved rollout. Do not represent local fixture tests as those results.
