# flakefinder — GitHub Action

Detect and track flaky tests on every CI run. The action ingests your test
report files, updates a per-branch history cache, comments on PRs with new vs
known flakes, uploads an HTML dashboard artifact, and can fail the job when
*new* flakes appear.

The examples pin the full commit SHA for `v1.2.3`. For features marked
**Since 1.3.0**, use the full commit SHA for `v1.3.0`.
[Release notes](../CHANGELOG.md#130)

## Quick start

```yaml
name: tests
on: [push, pull_request]
permissions:
  contents: read
  pull-requests: write   # needed for PR comments

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      - run: npm ci
      - run: npm test                       # your tests must write report files
      - name: flakefinder
        uses: DJJW26/flakefinder@fb32f83849203d552d39574c9f95e17db7fb27b5 # v1.2.3
        if: always()                        # analyze even when tests fail
```

> [!WARNING]
> **Never run this action under `pull_request_target` on untrusted (fork)
> PRs.** `pull_request_target` can have elevated permissions and access to
> repository secrets and the base branch cache. Run the fork's tests under
> the `pull_request` trigger above. With the default read-only token for
> fork PRs, analysis can continue even when the comment step lacks permission.
> To post comments on fork PRs, upload the reports as artifacts and read
> them as data in a separate `workflow_run` workflow that never executes PR code.

Before the first run, create a `flakefinder.config.json` in your repo (or run
`npx flakefinder init` locally and commit the result) pointing `reports` at the
files your test runner writes, e.g.:

```json
{ "reports": ["junit.xml"], "runner": "jest" }
```

Starting in `v1.2.1`, bare include patterns in the config file, such
as `junit.xml`, also match nested files. The Action continues to support
GitHub Actions glob syntax, including `!` exclusions. The explicit `reports`
input keeps its existing matching rules.

## How the history cache works

The Action persists three files from the history directory through
GitHub Actions cache: the JSONL history, verdict snapshot, and run baseline.
The cache format can change when upgrading. The first run after such an
upgrade may start with empty history.

Starting in `v1.2.1`, an Action step with a non-default
`working-directory` or a non-empty `history-key` stores these files under `<storeDir>/action-streams/<stream>/`.
This keeps steps that share a workspace or a configured store directory from
reading each other's history. These streams start fresh when upgrading from
a version that stored their files directly under `<storeDir>`. The default
root-directory stream continues to use `<storeDir>` directly. In `v1.2.0`,
every stream stores its files directly under its configured `<storeDir>`,
so steps in the same job should use distinct store directories.

- **Save key**: `flakefinder-history-<stream>-<sha>-<run id>-<run attempt>`,
  where `<stream>` is a short hash of the job id, the `working-directory` and
  the optional `history-key` input. Cache entries are immutable, so every run
  *attempt* saves under its own key. A re-run never collides with the first
  attempt's entry, so its history is not silently dropped.
- **Restore**: by the `flakefinder-history-<stream>-` prefix, so you get this
  stream's most recent cache on your branch, and on a new branch or PR the
  base or default branch's cache for the same stream. Re-runs prefer the
  previous attempt of the same workflow run. A stream with no matching
  cache starts with empty history.
- The cache contains run records and verdict comparisons. **Since 1.2.3.**
  New uploads redact recognized credential patterns from failure messages
  and stacks. The Action can restore older caches and redact their failure
  text on re-upload. Existing cache entries keep their original contents
  until deleted or evicted. The Action can also post redacted PR comments and
  upload a dashboard artifact to GitHub.

### Serialize jobs that share one cache stream

Overlapping jobs can restore the same snapshot and save different histories.
For a workflow whose runs write to the same stream, serialize them by ref.

```yaml
concurrency:
  group: flakefinder-${{ github.workflow }}-${{ github.ref }}
  queue: max
```

Use a shared group when several workflows write to the same stream. Keep
separate groups for independent streams. GitHub's default single-pending
mode can replace a pending run. Use `queue: max` on GitHub hosts that support
it when you want multiple runs to wait.
[GitHub concurrency reference](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)

### What "new flake" is compared against

`new-flaky-count`, the PR comment's Δ column and `fail-on-new-flakes` diff
this run's verdicts against a **baseline**: the verdict snapshot of the
*previous workflow run* (the last run on this branch, or the base branch).

A re-run prefers the cache from an earlier attempt of the same workflow
run. That cache records the original comparison in
`action-baseline.json`, so a flake flagged by the first
attempt can still fail the gate on a later attempt. A new workflow run
compares against the latest snapshot for its stream.

**Since 1.2.2.** The Action retains recent comparisons per stream, up to
`history-max-runs`, so a rerun can recover its original comparison even
after another workflow run updates the stream. **Since 1.2.3.** New baseline
records retain only the flaky tests needed for comparison and preserve the
same retry window.

**Since 1.3.0.** Baselines record the scoring version. If it differs from
the current scorer, the Action builds a fresh comparison and counts zero
new flakes on that run and its retries. The CLI uses the same rule. Existing
unversioned baseline records use scoring version 1.

### Matrix builds and `history-key`

**Since 1.3.0.** If jobs intentionally write results to one history, set
`FLAKEFINDER_ENVIRONMENT` on the Action step to a stable label such as
`linux-node24`. Evidence is scored within each label. The label leaves the
cache stream key and the test IDs in the new-flake gate unchanged.

Every matrix leg keeps its **own** history by default. The `history-key`
input defaults to `${{ toJSON(matrix) }}`, and its value is part of the
cache stream (see the save key above), so `node: 20` and `node: 22` (or
`os: ubuntu-latest` and `os: windows-latest`) never overwrite or inherit
each other's flake history. Outside a matrix the default evaluates to
`null`, which counts as "no key": the stream is just job + working
directory, as before.

Set `history-key` yourself when the default isn't what you want:

```yaml
jobs:
  test:
    strategy:
      matrix:
        os: [ubuntu-latest, windows-latest]
        node: [20, 22]
        shard: [1, 2, 3]
    runs-on: ${{ matrix.os }}
    steps:
      # …checkout, setup, run tests…
      - uses: DJJW26/flakefinder@fb32f83849203d552d39574c9f95e17db7fb27b5 # v1.2.3
        if: always()
        with:
          # equivalent to the default, but stable if you later add a
          # matrix dimension; shards run different tests, so keep them apart
          history-key: ${{ matrix.os }}-node${{ matrix.node }}-shard${{ matrix.shard }}
```

- **Rename-safe keys:** the default changes whenever you add or rename a
  matrix dimension, so each leg starts a new stream. An explicit key built
  from the dimensions you care about keeps the stream stable.
- **Never share one key across legs that run at the same time.** Only one
  of them can save per run (the others log "key taken"), so the others'
  history is lost. The same goes for two flakefinder steps in one job:
  give them different stream keys and, on `v1.2.0`, separate store directories.
- The key is hashed into the cache key, so any string works (no length or
  character limits).

## Inputs

| input | default | description |
|---|---|---|
| `reports` | _(from config)_ | Comma-separated report globs; overrides `flakefinder.config.json` |
| `github-token` | `${{ github.token }}` | Token used for PR comments |
| `fail-on-new-flakes` | `false` | Fail for new flakes or when current reports yield no usable test results |
| `skip-new-flakes-gate-on-missing-baseline` | `false` | **Since 1.3.0.** Warn and skip the new-flake comparison gate when no usable baseline exists |
| `comment` | `true` | Update the matching PR comment or create one if it is absent |
| `upload-dashboard` | `true` | Upload the HTML dashboard as artifact `flakefinder-dashboard-<stream>-<attempt>` |
| `history-max-runs` | `300` | History retention (number of runs) |
| `working-directory` | `.` | Directory with config + reports (monorepos) |
| `history-key` | `${{ toJSON(matrix) }}` | Extra cache-stream key. The default gives every matrix leg its own history; outside a matrix it is empty. See [Matrix builds](#matrix-builds-and-history-key) |

All inputs are validated before the action does anything. Booleans must be
`true`/`false`, `history-max-runs` an integer 1–100000, and
`working-directory` must exist. Every problem is listed in one failure
message. On a fresh history, discovery must find a report even with the gate
disabled. With the gate enabled, the current reports must contain usable
results before the Action updates the snapshot.

**Since 1.3.0.** Enable `skip-new-flakes-gate-on-missing-baseline` if a first
run, unavailable cache, or lost baseline should build history without failing
for new flakes. Reports, counts, and validation still run. An existing empty
snapshot is a valid baseline, so new flakes can still fail the gate.

**Since 1.3.0.** PR comment reads and updates retry on short-lived API
failures. Creating a comment gets one attempt because a lost response can
follow a successful creation.

## Outputs

| output | description |
|---|---|
| `flaky-count` | Total flaky tests (confirmed + retry + suspected) |
| `new-flaky-count` | Flakes not flagged in the previous run |
| `failing-count` | Deterministically failing tests |
| `report-json` | Path to the full JSON verdict report |

Starting in `v1.2.1`, a non-empty `history-key` (including a matrix
default) makes the Action write
`flakefinder-report-<stream>.json` and `flakefinder-dashboard-<stream>.html`
so multiple steps in the same working directory can retain their outputs.
An empty key uses `flakefinder-report.json` and `flakefinder-dashboard.html`,
the filenames used by `v1.2.0` for all streams. Use the `report-json` output
when passing the JSON path to another step.

## Dashboard artifact

The dashboard is one self-contained HTML file: inline CSS and
JavaScript, the report data embedded as JSON, no network requests, no
external fonts or scripts. It follows the viewer's light/dark system
preference (a toggle overrides it). Test names, suites and failure messages
are redacted for credential shapes, and control/bidi characters are shown
as visible escapes (`\u202e`) so a name can't be visually spoofed.

**Since 1.2.2.** The run chart groups reports and retries by logical run ID
and shows up to 50 runs with test results.

If you serve the file from a web server with a Content-Security-Policy,
the policy must allow inline code: `script-src 'unsafe-inline'` and
`style-src 'unsafe-inline'` (it can use `default-src 'none'` for other resources). A dashboard opened
from disk uses the local browser's policies.

## PR comment behavior

- One comment per PR and comment scope, updated in place. Root steps with
  no `history-key` use `<!-- flakefinder:report -->`. Steps with a custom
  working directory or history key use a stream-specific marker.
  Only a comment authored by the token's identity (or by a bot account when
  the default `GITHUB_TOKEN` is used) is ever updated. A marker pasted into
  someone else's comment is ignored. Failed API writes are logged as
  warnings.
- Test names and suites are escaped before they are rendered: @mentions,
  links/images and HTML can't be injected. Failure messages sit in a code
  fence longer than any backtick run they contain.
- Summary line: `N flaky (X new · Y known) · M failing · T tracked`.
- Table with per-test score, confidence and Δ vs the previous run.
- `<details>` blocks for up to 5 NEW flakes with the failure message and the
  exact `flakefinder quarantine add <testId>` command.
- Failure messages are scanned for credential shapes (API tokens, JWTs,
  `SECRET_KEY=…` assignments) and redacted before commenting.

## FAQ

**Do I need the config file if I set the `reports` input?**
No — the input overrides it. The config file is still useful for local runs.

**Which version should I pin?** Use the full commit SHA for the release you
want to run. The examples use `v1.2.3`.

**Private repos?** Yes; the default `GITHUB_TOKEN` works. PR comments need the
`pull-requests: write` permission. Comment on fork PRs may fail (token
restrictions) — the action warns and continues. Don't switch to
`pull_request_target` to get around this (see the warning at the top).

**Monorepo?** Set `working-directory` to the package root and use report globs
relative to it. To run from the repository root, use a glob such as
`packages/api/junit.xml`.

**Which report formats?** JUnit XML (pytest, jest-junit, surefire, go-junit…),
Jest/vitest JSON, Mocha JSON, `go test -json` output, **TAP** (e.g.
`node --test --test-reporter=tap > results.tap`; nested subtests become
`parent > child` suites, `# SKIP`/`# TODO` count as skipped) and **TRX**
(.NET, `dotnet test --logger trx`; the suite is the test class name), plus
Playwright JSON and pytest-json-report. The format is detected from file content, so a glob like
`"reports": ["results.tap", "**/TestResults/*.trx"]` is all it takes.

**What if my tests fail?** Add `if: always()` to the flakefinder step so it
still analyzes the reports (that's usually exactly when you want it).
