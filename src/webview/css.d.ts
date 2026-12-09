// esbuild bundles `import './styles.css'` into dist/webview/main.css; TypeScript needs this
// declaration for the side-effect import.
declare module '*.css';
