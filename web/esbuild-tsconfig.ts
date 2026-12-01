/**
 * The compiler options esbuild needs, written here instead of read from the nearest `tsconfig.json`.
 * The shared files under `../src` sit beside the Expo `tsconfig.json`, which extends
 * `expo/tsconfig.base`; without this the build and the tests only worked where the root
 * `node_modules` was installed. A string, not an object: with an object Vite still goes looking for
 * the file. Read by `vite.config.ts` and `vitest.config.ts`.
 */
export const TSCONFIG_RAW = JSON.stringify({
  compilerOptions: {
    target: "ES2022",
    jsx: "react-jsx",
    useDefineForClassFields: true,
    verbatimModuleSyntax: false,
  },
});
