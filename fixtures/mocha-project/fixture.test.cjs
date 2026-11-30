const { appendFileSync, existsSync, writeFileSync } = require('node:fs');

function record(name) {
  appendFileSync('calls.txt', `${name}\n`);
}

describe('selection', () => {
  it('flaky test', () => {
    record('flaky');
    if (!existsSync('marker')) {
      writeFileSync('marker', 'seen');
      throw new Error('intentional first-attempt failure');
    }
  });

  it('stable test', () => record('stable'));

  it('quarantined', () => {
    record('quarantined');
    throw new Error('quarantine missed this test');
  });

  it('outside filter', () => {
    record('outside');
    throw new Error('runner filter missed this test');
  });
});
