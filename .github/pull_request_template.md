## What

<!-- one paragraph -->

## Why

<!-- link the issue, or explain the motivation -->

## Checklist

- [ ] `npm run typecheck` && `npm test` && `npm run lint` pass
- [ ] New behavior has tests (table-driven where it's engine logic)
- [ ] New parser → fixture file in `tests/parsers-fixtures/` shaped like REAL tool output
- [ ] Updated the usage or Action guide for behavior changes and `docs/PLAN.md` for contract changes
- [ ] Ran strict E2E when changing CLI or runner behavior ([commands](../CONTRIBUTING.md#cross-platform-cli-checks))
- [ ] Rebuilt and committed changed bundles with `npm run build`
- [ ] No new runtime dependencies (or a linked issue justifying one)
