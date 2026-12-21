import { isFlakyVerdict } from '../engine/classification.js';
import type { Classification } from '../types.js';

interface ClassPresentation {
  terminal: { label: string; colorCode: string };
  markdown: string;
  dashboard: { label: string; short: string; color: string };
  failure: boolean;
}

// Declaration order is the terminal section order and dashboard sort/filter order.
export const CLASS_META = {
  'flaky-confirmed': {
    terminal: { label: 'FLAKY (confirmed)', colorCode: '31' },
    markdown: 'flaky ✅❌',
    dashboard: { label: 'Flaky (confirmed)', short: 'Flaky', color: 'confirmed' },
    failure: false,
  },
  'flaky-retry': {
    terminal: { label: 'FLAKY (retry-rescued)', colorCode: '33' },
    markdown: 'flaky 🔁',
    dashboard: { label: 'Flaky (retry-rescued)', short: 'Retry-rescued', color: 'retry' },
    failure: false,
  },
  'flaky-suspected': {
    terminal: { label: 'FLAKY (suspected)', colorCode: '33' },
    markdown: 'flaky ❓',
    dashboard: { label: 'Flaky (suspected)', short: 'Suspected', color: 'suspected' },
    failure: false,
  },
  failing: {
    terminal: { label: 'FAILING', colorCode: '31' },
    markdown: 'failing',
    dashboard: { label: 'Failing', short: 'Failing', color: 'failing' },
    failure: true,
  },
  'new-failure': {
    terminal: { label: 'NEW FAILURE', colorCode: '35' },
    markdown: 'new failure',
    dashboard: { label: 'New failure', short: 'New failure', color: 'newfail' },
    failure: true,
  },
  passing: {
    terminal: { label: 'PASSING', colorCode: '32' },
    markdown: 'passing',
    dashboard: { label: 'Passing', short: 'Passing', color: 'passing' },
    failure: false,
  },
  skipped: {
    terminal: { label: 'SKIPPED', colorCode: '90' },
    markdown: 'skipped',
    dashboard: { label: 'Skipped', short: 'Skipped', color: 'skipped' },
    failure: false,
  },
  gone: {
    terminal: { label: 'GONE', colorCode: '90' },
    markdown: 'gone',
    dashboard: { label: 'Gone', short: 'Gone', color: 'gone' },
    failure: false,
  },
} satisfies Record<Classification, ClassPresentation>;

export const CLASS_ORDER = Object.keys(CLASS_META) as Classification[];
export const PROBLEM_CLASSES = CLASS_ORDER.filter(
  (classification) => isFlakyVerdict({ classification }) || CLASS_META[classification].failure,
);
export const OTHER_CLASSES = CLASS_ORDER.filter((c) => !PROBLEM_CLASSES.includes(c));
