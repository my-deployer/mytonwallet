import { loadAddonModules } from './load';

export default loadAddonModules<readonly string[]>('api', 'walletStorageKeys.ts').flat();
