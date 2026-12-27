/* eslint-disable @typescript-eslint/no-require-imports, no-console */

// Starts the fake Ledger of tests/fakeLedger for the Maestro cases ("Fake Ledger" in tests/maestro/WRITING_FLOWS.md)
require('@babel/register')({
  extensions: ['.ts'],
  ignore: [/node_modules/],
  presets: [
    ['@babel/preset-env', { modules: 'commonjs', targets: { node: 'current' } }],
    '@babel/preset-typescript',
  ],
});

const { startFakeLedgerServer } = require('../fakeLedger/server.ts');

startFakeLedgerServer({ log: (message) => console.log(`${new Date().toISOString()} ${message}`) }).then(({ port }) => {
  console.log(`The fake Ledger listens on http://127.0.0.1:${port}`);
}, (error) => {
  console.error(error);
  process.exitCode = 1;
});
