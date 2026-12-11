/**
 * Testrunner für das Mastering Studio.
 * Nutzt das dependency-freie Harness des Repositories.
 *
 *   node mastering/tests/run.mjs
 *   npm run test:mastering
 */

import { run } from '../../tests/harness.mjs';

const suites = [
  './dsp.test.mjs',
  './analysis.test.mjs',
  './wav.test.mjs',
  './decision.test.mjs',
  './music.test.mjs',
  './export.test.mjs',
  './backup.test.mjs',
  './tutorial.test.mjs',
  './fixtures.test.mjs',
];

for (const s of suites) {
  await import(s);
}

const result = await run();
if (result.failed > 0) {
  process.exitCode = 1;
}
