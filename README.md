# flakefinder

**Find flaky tests locally and track them in CI.**

[![CI](https://github.com/DJJW26/flakefinder/actions/workflows/ci.yml/badge.svg)](https://github.com/DJJW26/flakefinder/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/flakefinder)](https://www.npmjs.com/package/flakefinder)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D18-green.svg)](package.json)

flakefinder wraps your existing test command and shows which tests passed on
retry and which failures persisted. In CI, it reads the reports your tests
already produce and builds a history you can review in the terminal, an HTML
dashboard, or GitHub pull requests.

## Who it’s for

If your team regularly reruns red builds, flakefinder can show which tests
repeatedly cost you time. It accepts mixed report formats, including Playwright
JSON, pytest reports, and Go test output, so you can use it across a repo with
multiple test runners. The CLI stores history locally and requires no hosted
account or separate service.

## How it works

Two modes, one history store.

**INSTANT — `flakefinder run -- <command>`**
Wraps your command and re-runs it when it fails (up to `--retries` extra
attempts). A test that fails on attempt 1 and passes on attempt 2 of the same
invocation was *rescued by a retry*. A test that still fails on the final
attempt is reported as a persistent failure. The exit code lets CI distinguish
a run with only retry-rescued tests from one with failures still present.

**HISTORY — `flakefinder ingest` / `report` / `html`**
Flakefinder records test outcomes in a local JSONL history file (`.flakefinder/history.jsonl` by default).
The engine replays each test's timeline. Same-commit flips
(a failure and a pass on one commit), retry
rescues, and flip-flop patterns across commits (or across runs, when no git
metadata exists) each count toward a 0–100 flake score with a confidence
value. Weeks of CI runs turn into a ranked list of worst offenders.

### Classification

| Verdict | Meaning |
|---|---|
| `FLAKY (confirmed)` | observed a failure and a pass on the same code state |
| `FLAKY (retry-rescued)` | failed, then passed on a retry of the same run |
| `FLAKY (suspected)` | result flipped ≥ 2 times across commits/runs; score-gated |
| `FAILING` | last five observed runs all failed, or all available runs if fewer than five, with at least `minRuns` |
| `NEW FAILURE` | failed on the latest run, not enough data yet to say more |
| passing / skipped / gone | healthy, always-skipped, not seen in 30 runs |

Tags: `slow` (median over `slowThresholdMs`, or p95 far above the suite
median), `recently-fixed` (failed historically, stably passing now),
`long-unseen`.

## Quickstart

Configure your test runner to emit a machine-readable report using the
table below. For example, with Jest:

```console
$ npx flakefinder init
created flakefinder.config.json (runner: jest)

next step — make your runner emit machine-readable reports:
  jest: add the jest-junit reporter (npm i -D jest-junit), jest.config:
    reporters: ['default', ['jest-junit', { outputDirectory: '.', outputName: 'junit.xml' }]]

$ npx flakefinder run -- npm test
flakefinder: attempt 1/3 → npm test
  … your normal test output — attempt 1 fails …
flakefinder: attempt 2/3 → npm test
  … the flaky test passes this time; the other test still fails …
flakefinder: attempt 3/3 → npm test
  … the other test still fails on the final attempt …

  … flakefinder reports the recovered test and the remaining failure …
  … the command exits with status 1 …

$ npx flakefinder report          # terminal table from accumulated history
$ npx flakefinder report --flakes-only --no-color   # CI-friendly, problems only
$ npx flakefinder html            # writes flakefinder-report.html — open it
```

The excerpt illustrates the Jest fixture in `fixtures/jest-project`. Its
`flaky-counter` fails on odd invocations, and `always-fail` fails every time.

## Supported report formats

| Format | Runners | How to make your runner emit it |
|---|---|---|
| JUnit XML | pytest, Jest (jest-junit), vitest (junit reporter), Maven/surefire, anything JUnit-shaped | pytest: `--junitxml=junit.xml` · jest: `reporters: ['default', ['jest-junit', { outputDirectory: '.', outputName: 'junit.xml' }]]` |
| Jest-compatible JSON | Jest, Vitest | Jest `jest --json --outputFile=jest.json` or Vitest `vitest run --reporter=json --outputFile=jest.json` |
| Mocha JSON | Mocha, mocha-wrapper runners | `mocha --reporter json --reporter-options output=test-results/report.json` |
| go test -json | Go | `go test -json ./... > test-output.jsonl` (add `-count=1` to defeat Go's result cache) |
| TAP | node:test (`--test-reporter=tap`), TAP14 producers | `node --test --test-reporter=tap > tap.txt` |
| TRX | .NET (`dotnet test`), VSTest | `dotnet test --logger "trx;LogFileName=results.trx"` |
| Playwright JSON | Playwright (per-attempt retries) | `npx playwright test --reporter=json > pw.json` |
| pytest-json-report | pytest with the `pytest-json-report` plugin | `pytest --json-report --json-report-file=report.json` |

Reports may be UTF-8 or UTF-16 (e.g. PowerShell `>` output) and may be gzip-compressed.

The parser is auto-detected per file from its content, so mixed reports in one
repo are fine. Point `flakefinder.config.json` → `reports` globs at them.

## GitHub Action

```yaml
      - run: npm test            # your tests write report files
      - name: flakefinder
        uses: DJJW26/flakefinder@1bacd3fab671dfadeae31ca73a050f98e026b6f9 # v1.2.1
        if: always()
        with:
          fail-on-new-flakes: 'false'
```

The action caches `.flakefinder/` between runs (history-aware verdicts),
comments on PRs with **new vs known** flakes, uploads the HTML dashboard as an
artifact, and can fail the job when *new* flakes appear. Matrix legs keep
separate histories automatically. Full input/output reference, matrix and
monorepo recipes: [docs/github-action.md](docs/github-action.md).

Start with reporting and review the results from your own suite before
enabling `fail-on-new-flakes`. The example pins the commit tagged `v1.2.1`. For the
latest fixes, use the full commit SHA from the
[current release](https://github.com/DJJW26/flakefinder/releases/latest).

## Quarantine

Replace `YOUR_TEST_ID` with the ID from `flakefinder report --format json`.

```console
$ npx flakefinder quarantine add YOUR_TEST_ID --reason "order-dependent"
$ npx flakefinder quarantine list
$ npx flakefinder run -- npm test     # supported runners exclude the quarantined tests
$ npx flakefinder quarantine remove YOUR_TEST_ID
$ npx flakefinder quarantine prune    # releases entries with positive evidence of health
```

Exclusion is done with runner flags — `pytest --deselect`, `jest -t`,
`mocha --grep` — computed from the quarantine list at run time. flakefinder
**never edits your test files**; remove the entry and the test is back.
Package-manager wrappers forward the flags using the package manager's
argument rules. For example, npm uses `--` and pnpm forwards the flags directly.
Go 1.20 and later provide `go test -skip`. Flakefinder tracks and reports Go
quarantine entries without applying the flag automatically.

## Design principles

- **Local-first.** The CLI keeps test history on disk. The optional GitHub
  Action uses GitHub for caching, dashboard artifacts, and PR comments.
- **Small CLI.** A single entry file with two direct runtime dependencies
  (`commander` and `fast-xml-parser`), installed by npm.
- **Exit codes you can script.** For `run`, `0` means clean or retry-rescued
  tests only, `1` means a failure persisted, and `2` means a usage or
  environment error.
- **Deterministic.** Classification, scores, and confidence are transparent
  rules over your history. The same history and evaluation time produce the
  same verdict.

## FAQ

**How much overhead does `run` add?**
Retries run only after a failed attempt. By default, supported runners retry
just the failed tests when the reports identify them. Other retries rerun the
full command. A green suite runs once. Set the retry limit with `-R` or `liveRetries`, or ingest reports
directly to skip live retries.

**What happens when tests get renamed?**
A rename starts a new history. See the usage guide for file and report scopes
available in `1.2.1` and later. [Test identity](docs/USAGE.md#test-identity)

**Monorepo support?**
Yes — run each package with `--cwd <dir>` (config, reports, and store resolve
relative to it), or use the Action's `working-directory` input. Each package
keeps its own history store.

**Does it modify my tests or my runner config?**
`init` creates `flakefinder.config.json`. `run` invokes your command, reads its
reports, and saves history. Quarantine applies runner filters. Configure your
test runner to write reports using the supported formats above.

**Where does my data live, and who can see it?**
By default the CLI writes `.flakefinder/history.jsonl` under the working
directory. Multiple records can belong to one run. The Action stores history
in GitHub Actions cache and can publish PR comments and a dashboard artifact.
With GitLab credentials configured, `flakefinder ci` can post an MR note.
See the [privacy details](docs/USAGE.md#privacy).

**Does it work with runner X?**
If X can emit JUnit XML, Jest JSON, Mocha JSON, `go test -json`, TAP, TRX,
Playwright JSON, or pytest-json-report,
yes — that covers most of the ecosystem.

## Development

```console
$ npm ci && npm run build           # build the CLI and Action bundles
$ npm test                          # unit tests
$ npm run e2e                       # real jest/pytest/go fixtures, end to end
```

The fixtures under `fixtures/` are three real mini-projects (Jest, pytest, Go)
with a deterministic file-counter flake — the e2e harness proves the whole
pipeline: run → retries → classify → report → dashboard → quarantine.

## Project documentation

- [Usage guide](docs/USAGE.md) for CLI commands, configuration, and report formats.
- [Technical guide](docs/EXPLAINER.md) for architecture and scoring.
- [Project context](docs/PROJECT_CONTEXT.md) for the codebase and build map.
- [Release runbook](docs/RELEASING.md) for preparing releases and verifying Windows, Ubuntu, and macOS builds.

## Contributing

Issues and PRs welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). The GitHub Action bundle includes third-party packages; their
licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
