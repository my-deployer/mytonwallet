import {
  beginSecretMigrationRun, endSecretMigrationRun, forgetSecretMigrationRun,
} from '../../../global/helpers/enclave';
import { enclave } from '../../../enclave';
import { exportSecrets } from './enclave';

jest.mock('../../../enclave', () => ({
  enclave: { exportSecrets: jest.fn(() => Promise.resolve({ '0-mainnet': 'secret' })) }, legacyAuth: {},
}));

it('gives the SDK the bulk read only with the token the app has handed to a migration run', async () => {
  const read = (token = 'token') => exportSecrets('["0-mainnet"]', token);

  await expect(read()).rejects.toThrow('No migration needs the secrets');

  const run = beginSecretMigrationRun('token')!;
  // The password came before the SDK started, and its first report of the version makes the app forget the run
  forgetSecretMigrationRun();
  await expect(read()).resolves.toBe('{"0-mainnet":"secret"}');
  await expect(read('other')).rejects.toThrow('No migration needs the secrets');
  endSecretMigrationRun(run);

  await expect(read()).rejects.toThrow('No migration needs the secrets');
  expect(enclave.exportSecrets).toHaveBeenCalledTimes(1);
});
