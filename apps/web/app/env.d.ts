/// <reference types="vite/client" />

declare const __RONDO_WEB_VERSION__: string | undefined

declare module '*.md?raw' {
  const markdown: string
  export default markdown
}
