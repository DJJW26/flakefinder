import { renderJson } from '../report/json.js';
import { renderMarkdown } from '../report/markdown.js';
import { renderTerminal } from '../report/terminal.js';
import type { ResolvedConfig, TestVerdict } from '../types.js';

type ReportRenderer = (input: {
  verdicts: TestVerdict[];
  cfg: ResolvedConfig;
  asOf?: number;
  color: boolean;
  flakesOnly: boolean;
  allRows: boolean;
  threshold?: number;
}) => string;

const PROBLEM_ALWAYS: readonly TestVerdict['classification'][] = [
  'flaky-confirmed',
  'flaky-retry',
  'failing',
  'new-failure',
];

export const reportFormats: ReadonlyMap<string, ReportRenderer> = new Map<string, ReportRenderer>([
  [
    'table',
    ({ verdicts, color, flakesOnly, allRows, threshold }) =>
      renderTerminal(verdicts, { color, flakesOnly, allRows, threshold }),
  ],
  ['json', ({ verdicts, cfg, asOf }) => renderJson(verdicts, cfg, asOf)],
  [
    'md',
    ({ verdicts, allRows, threshold }) => {
      const rows =
        threshold === undefined
          ? verdicts
          : verdicts.filter(
              (v) =>
                PROBLEM_ALWAYS.includes(v.classification) ||
                (v.classification === 'flaky-suspected' && v.flakeScore >= threshold),
            );
      return renderMarkdown(rows, { flakesOnly: !allRows, allRows });
    },
  ],
]);

export const reportFormatNames = [...reportFormats.keys()];
