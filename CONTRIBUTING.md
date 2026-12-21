# Contributing to flakefinder

Thanks for helping make CI less flaky. This repo is intentionally small and
dependency-light — please keep it that way.

For vulnerability reports, see the [security policy](SECURITY.md).

## Setup

Use Node 24 for development. CI also runs the source tests on Ubuntu with Node
22 and 26. The published CLI supports Node 18+, and CI installs and exercises
the npm tarball on Windows, Ubuntu, and macOS with Node 18 and 24.

```bash
git clone https://github.com/DJJW26/flakefinder.git
cd flakefinder
npm ci
npm test
npm run typecheck
npm run lint
npm run build
npm run e2e
```

## Ground rules

- **No new runtime dependencies** without opening an issue first. The CLI
  builds to a single entry file with two direct runtime dependencies
  (`commander` and `fast-xml-parser`).
- **The engine contract is docs/PLAN.md §5.** Classification precedence, score
  arithmetic and confidence formulas are behavioral contracts covered by
  table-driven tests. If you change behavior, change docs/PLAN.md and the tests in
  the same PR.
- **Handle malformed reports gracefully.** Return usable results alongside warnings.
- **Quarantine preserves test source files.** Runner adapters may use flags
  or a temporary plugin to apply exclusions.
- **dist/ is committed.** The GitHub Action runs `dist/action/index.cjs`.
  Rebuild and commit changed bundles when source changes affect them. CI checks
  bundle freshness. Git should record `dist/cli.js` with mode `100755`; check
  it with `git ls-files -s -- dist/cli.js`.
- Tests are colocated (`src/**/*.test.ts`). New parser? Add a fixture report
  file under `tests/parsers-fixtures/` shaped like real tool output.

## Adding a report format

1. Create `src/parsers/<name>.ts` implementing `ReportParser` from `src/types.ts`.
2. Add real-shaped fixtures to `tests/parsers-fixtures/` (happy path + malformed).
3. Register in `src/parsers/index.ts` and verify content detection and the shared ingestion path in
   `src/application/ingest-reports.ts`.
4. Update the format table in [README.md](README.md) and the [usage guide](docs/USAGE.md#report-formats).

## Updating runner support

Define runner detection, default report globs, and quarantine support in
`src/runner/catalog.ts`. Runner-specific flags, environment variables, and
temporary plugin setup belong in `src/runner/adapters.ts` or the helpers
called by `src/runner/prepare-attempt.ts`. Exercise the runner through the
`run` command when changing report collection, retries, or quarantine flags.

## Cross-platform CLI checks

Use `node:path` for filesystem operations and pass arguments as an array
when spawning commands. Keep platform-specific quoting and process handling
in the runner helpers. Cover changes there with behavior tests that run on
all CI hosts, using fixture paths relative to the test project.

For changes to spawning, quoting, or filesystem behavior, test from a checkout
whose absolute path contains a space. On Windows, use PowerShell and
`cmd.exe` to exercise the npm-installed CLI shim. The invoking shell parses
your command line first. Quote spaced arguments, and use the shell's own
builtins and quoting rules when passing pipelines or redirects. CI uses
Ubuntu and macOS for the POSIX side of this check. The original failing Linux distro
and command are unknown. The reference fork is `arahe-dev/flakefinder`.

The E2E runner uses real Jest, Mocha, pytest, and Go fixtures. Use the strict
mode that CI uses to require all four. Install the Go version from
`fixtures/go-project/go.mod`, put Go and Python on `PATH`, and install the
Python fixture requirements with
`python -m pip install -r fixtures/pytest-project/requirements.txt`.

| Shell | Strict E2E commands |
| --- | --- |
| PowerShell | `$env:FF_E2E_STRICT = '1'` then `npm run e2e` |
| Command Prompt | `set "FF_E2E_STRICT=1"` then `npm run e2e` |
| POSIX shell | `FF_E2E_STRICT=1 npm run e2e` |

The `ci` workflow runs the source and fixture checks and ends with the
`Release parity` check. Each workflow run packs the npm CLI once and verifies
its SHA-256 in all six Windows, Ubuntu, and macOS runtime jobs. The packed checks
cover the executable users install from npm. The reusable workflow also
smoke-tests the checked-in Action bundle against a JUnit report.

## Releasing (maintainers)

See [Releasing flakefinder](docs/RELEASING.md) for preparing a release PR,
checking the exact tag and artifacts, and configuring npm Trusted Publishing.

## PR checklist

- [ ] `npm run typecheck`, `npm test`, `npm run lint` pass
- [ ] Changed bundles from `npm run build` committed
- [ ] Strict E2E passes for changes that affect runner or CLI behavior
- [ ] Update the [usage guide](docs/USAGE.md) or [Action guide](docs/github-action.md) for user-facing behavior changes and [the plan](docs/PLAN.md) for shared contract changes.
- [ ] No new runtime dependencies (or issue link justifying one)
