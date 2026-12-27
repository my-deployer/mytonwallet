import fs from 'fs';
import path from 'path';

// Jest has no `import.meta.glob`, so read the modules from the same paths as Vite.
export function loadAddonModules<T>(dir: string, fileName = 'addon.ts') {
  const root = path.resolve(__dirname, '../../src', dir);

  return fs.readdirSync(root)
    .map((name) => path.join(root, name, fileName))
    .filter((file) => fs.existsSync(file))
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    .map((file) => (require(file) as { default: T }).default);
}
