// The shell and the page need these keys before the API worker starts. Load only the lists, never the addon code.
const modules = import.meta.glob<{ default: readonly string[] }>('../api/*/walletStorageKeys.ts', { eager: true });

export default Object.values(modules).flatMap((module) => module.default);
