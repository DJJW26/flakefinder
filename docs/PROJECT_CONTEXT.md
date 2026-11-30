# Flakefinder project context and build handoff

Flakefinder is a local-first TypeScript CLI and GitHub Action that detects flaky tests from test reports and live retries. It keeps a history of test outcomes, distinguishes intermittent failures from persistent ones, and supports quarantine and CI reporting. The GitHub repository is `DJJW26/flakefinder`.

## Where to start

| Task | Start here |
| --- | --- |
| Install or use the CLI, choose report formats, interpret exit codes | [Usage](USAGE.md) |
| Understand scoring and product behavior | [Scoring contract](PLAN.md#5-detection-algorithm), [technical guide](EXPLAINER.md), and [engine tests](../src/engine) |
| Set up a development checkout or write cross-platform changes | [Contributing](../CONTRIBUTING.md) |
| Integrate the GitHub Action | [GitHub Action guide](github-action.md) and [action.yml](../action.yml) |
| Prepare, verify, or publish a version | [Release runbook](RELEASING.md) and [release workflow](../.github/workflows/release.yml) |
| Review release history | [Changelog](../CHANGELOG.md) and Git history |

## Code and data flow

`run` launches a test runner and collects reports. `ingest` accepts existing reports. The CLI and Action share an ingestion service that decodes reports, normalizes test identities, and creates run records. The entry points choose how to handle diagnostics, persist results, classify tests with `classifyAll`, and format verdicts. A run can contain multiple report records and retry attempts under one `runId`. Scoring uses evidence such as outcome changes on the same code state and failures that pass on retry. The shared data contracts live in [src/types.ts](../src/types.ts).

| Area | Code and behavior |
| --- | --- |
| CLI and setup | [src/cli/index.ts](../src/cli/index.ts) registers commands. The `run`, `ingest`, `ci`, and `quarantine` handlers live in [src/cli/commands](../src/cli/commands). [src/config.ts](../src/config.ts) validates JSONC configuration and resolves paths. [src/doctor.ts](../src/doctor.ts) diagnoses setup issues. |
| Report input | [src/parsers/index.ts](../src/parsers/index.ts) detects JUnit XML, Jest/Vitest JSON, Mocha JSON, Go test JSON lines, TAP, TRX, Playwright JSON, and pytest JSON reports. [src/util/read-text.ts](../src/util/read-text.ts) handles report encodings and gzip. [ingest-reports.ts](../src/application/ingest-reports.ts) owns the shared ingestion flow. [CLI discovery](../src/application/report-discovery.ts) and the [Action adapter](../src/action/report-discovery.ts) share bare config pattern expansion. The Action also supports GitHub Toolkit glob syntax. Real parser samples are under `tests/parsers-fixtures`. |
| Live runs | [src/runner/wrap.ts](../src/runner/wrap.ts) handles subprocesses, shell operators, retries, timeouts, and report discovery. [catalog.ts](../src/runner/catalog.ts) owns runner detection, report defaults, and capabilities. [prepare-attempt.ts](../src/runner/prepare-attempt.ts) coordinates runner arguments, environment, and temporary plugins. [git-state.ts](../src/runner/git-state.ts) identifies clean and dirty code states. |
| Storage and scoring | [src/store/history-store.ts](../src/store/history-store.ts) handles atomic batch writes, malformed records, write locking, and pruning for JSONL history. [baseline-store.ts](../src/store/baseline-store.ts) serializes comparison and snapshot updates with the same lock. The default file is `.flakefinder/history.jsonl`. [src/engine/classify.ts](../src/engine/classify.ts) computes verdicts, and [stats.ts](../src/engine/stats.ts) computes duration statistics. [runs.ts](../src/engine/runs.ts) groups logical runs for scoring and dashboards. |
| Quarantine and output | [src/quarantine/manager.ts](../src/quarantine/manager.ts) handles quarantine entries and runner exclusions. [src/report](../src/report) includes terminal, JSON, Markdown, HTML, and GitLab integration. |
| GitHub Action | [src/action/index.ts](../src/action/index.ts) wires GitHub services into [main.ts](../src/action/main.ts). The Action uses a history cache and [baseline records](../src/store/baseline-store.ts) to identify new flakes, generate summaries and artifacts, and optionally comment or fail the CI step. |

## Build and verification

Use Node 24 for development. The installed CLI supports Node 18 and newer. The Action bundle targets the separate GitHub Actions Node 24 runtime. The two direct CLI runtime dependencies are `commander` and `fast-xml-parser`.

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run test:coverage
npm run build
npm run e2e
npm run perf
node scripts/third-party-notices.mjs --check
```

- [tsup.config.ts](../tsup.config.ts) builds [the CLI entry point](../src/cli/entry.ts) into `dist/cli.js` and the self-contained GitHub Action into `dist/action/index.cjs`. The CLI keeps its npm dependencies external. Build output is committed. `dist/cli.js` has Git mode `100755`.
- Colocated Vitest tests are under `src`. `tests` also holds release-script tests and parser samples. Coverage gates apply to the engine, parsers, and history store.
- [scripts/e2e.mjs](../scripts/e2e.mjs) runs real Jest, Mocha, pytest, and Go projects from scratch directories. Set `FF_E2E_STRICT=1` to require all four. pytest and Go need to be available locally. `FF_E2E_NOBUILD=1` uses the existing built CLI.
- [scripts/packed-smoke.mjs](../scripts/packed-smoke.mjs) accepts an absolute `.tgz` path and an expected SHA-256. It installs the tarball in a temporary directory and invokes the installed CLI shim to check ingest, report, HTML, and live retry behavior with spaced paths and redirection.

## CI and releases

[ci.yml](../.github/workflows/ci.yml) calls [verify.yml](../.github/workflows/verify.yml) and reports the stable `Release parity` check. The reusable workflow builds and packs once on Ubuntu with Node 24. Windows, Ubuntu, and macOS jobs verify the digest and install the same tarball on Node 18 and Node 24. Real runner fixtures run on all three operating systems in strict mode. Ubuntu also runs source tests on Node 22 and 26.

[release.yml](../.github/workflows/release.yml) validates the version tag, default-branch ancestry, package metadata, and changelog. It calls the same verification workflow and publishes the verified tarball through npm Trusted Publishing. The GitHub Release follows a successful npm publish. `scripts/release.mjs <version>` prepares reviewable local changes. Tagging and pushing the chosen version are separate maintainer steps. Follow the [release runbook](RELEASING.md) for the exact procedure.

## Verified repository snapshot

Refs and npm metadata verified November 30, 2026.

| Ref at snapshot | Commit or version | State |
| --- | --- | --- |
| `origin/main` | `e26c5dc` | Includes architecture changes through [PR #9](https://github.com/DJJW26/flakefinder/pull/9). |
| `v1.2.1` | `1bacd3f` | Published CLI and Action release. [Release workflow](https://github.com/DJJW26/flakefinder/actions/runs/46239385173) |
| npm `latest` | `1.2.1` | Verified with `npm view flakefinder dist-tags`. [npm package](https://www.npmjs.com/package/flakefinder) |
| Local architecture branch | `39792c9` | Last code commit on `codex/architecture-run-summaries` before the docs refresh. Includes the remaining architecture changes and was verified on Windows with source tests, strict fixture E2E, and npm tarball installation. |

The [Unreleased changelog](../CHANGELOG.md#unreleased) describes source
build behavior beyond `v1.2.1`. npm Trusted Publishing is configured for
the next release. Its first live publication is pending.

The Windows parity work was merged and its remote branch was deleted. The
original failing Linux distribution and command are unknown. The release
matrix covers Windows, Ubuntu, and macOS.

## Refresh this context

Treat `docs/local/` as a machine-local archive of planning, handoff, and QA
notes. Use the tracked guides and current source to confirm any instructions
or status from those notes.

Use `git status --short --branch`, `git log -1 --oneline`, and `git remote -v` to orient a fresh session. Update the dated snapshot with the exact tested commit and CI link when branch or release status changes. Keep command details in the existing usage and release guides and link them here.
