# `@tamesystems/jde-classic-page`

Zero-dependency Node.js build, packaging, Vite integration, and local E1 Shell testing harness for JD Edwards EnterpriseOne Classic Pages (`Upload HTML Content`).

Framework-agnostic: works with vanilla HTML/CSS/JS, Vite, React, Vue, Svelte, Remix, or any static bundler — zero Remix or Rondo dependencies.

## Entry points

| Subpath                                 | Runtime        | Runtime Deps                    | Contents                                                                                                                                                                                                  |
| --------------------------------------- | -------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tamesystems/jde-classic-page`         | Node >= 22.2.0 | `0`                             | `validateClassicPageFiles`, `validateClassicPageDirectory`, `writeZip`, `readZipEntries`, `packageClassicPage`, `formatPackageSummary`, `checkProductionConfig`, `resolveBuildVersion`, `UNKNOWN_VERSION` |
| `@tamesystems/jde-classic-page/vite`    | Node >= 22.2.0 | `0` (optional peer `vite >= 6`) | `classicPagePlugin`, `classicPageEntry`, `versionMeta`, `buildVersion`, `aisProxy`, `createAisProxyConfig`, `parseDevProxy`, `parseProxyPath`, `loadDotEnvFiles`                                          |
| `@tamesystems/jde-classic-page/testing` | Node >= 22.2.0 | `0`                             | `startInteractiveE1Shell`, `runInHeadlessE1Shell`, `renderE1ShellHtml`, `findChrome`, `resolveStaticDistFile`                                                                                             |

ZIP entries use relative file paths with forward slashes. Both ZIP functions reject drive prefixes and empty, `.` or `..` path segments. Each archive can contain up to 64 MiB of uncompressed file data in total.

## Quick example

### Vite config (`vite.config.ts`)

```ts
import { defineConfig } from 'vite'
import { aisProxy, buildVersion, classicPagePlugin } from '@tamesystems/jde-classic-page/vite'

export default defineConfig(({ command, mode }) => {
  const version = buildVersion(command, import.meta.dirname)
  return {
    base: './',
    plugins: classicPagePlugin({ page: 'orders', version }),
    server: {
      proxy: aisProxy(mode, [import.meta.dirname]),
    },
  }
})
```

### Packaging a built Classic Page

```ts
import { formatPackageSummary, packageClassicPage } from '@tamesystems/jde-classic-page'

const result = packageClassicPage({
  page: 'orders',
  distDir: './dist',
  releaseDir: './release',
})

process.stdout.write(formatPackageSummary(result))
```

### Local interactive E1 Shell harness

```ts
import { startInteractiveE1Shell } from '@tamesystems/jde-classic-page/testing'

const shell = await startInteractiveE1Shell({
  page: 'orders',
  distDir: './dist',
  port: 4190,
})

process.stdout.write(`E1 Shell running at ${shell.url}\n`)
```

## License & Trademarks

MIT © Tame Systems. Oracle, JD Edwards, and EnterpriseOne are registered trademarks of Oracle and/or its affiliates; this project is independent and not affiliated with or endorsed by Oracle.
