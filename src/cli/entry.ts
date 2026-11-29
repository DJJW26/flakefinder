import { main } from './index.js';

main(process.argv.slice(2))
  .then((code) => {
    if (code !== 0) process.exitCode = code;
  })
  .catch((err: Error) => {
    console.error(`flakefinder: ${err.message}`);
    process.exitCode = 2;
  });
