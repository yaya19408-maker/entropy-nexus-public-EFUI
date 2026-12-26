/** 建置時決定(electron.vite.config.ts):只有測試建置與開發模式為 true。 */
declare const __TEST_HOOKS__: boolean;

declare module '*.png?asset' {
  const path: string;
  export default path;
}
