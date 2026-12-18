import { execFile, type SpawnOptions } from 'node:child_process'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { afterEach, expect, it, vi } from 'vite-plus/test'

import { resolveStaticDistFile, runInHeadlessE1Shell, startInteractiveE1Shell } from './testing.ts'

// Use the Node executable on every platform, passing the fixture as its entry point.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    spawn: (script: string, args: string[], options: SpawnOptions) =>
      actual.spawn(process.execPath, [script, ...args], options),
  }
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return { ...actual, realpathSync: vi.fn(actual.realpathSync) }
})

const roots: string[] = []
function fixture() {
  const root = fs.mkdtempSync(join(tmpdir(), 'jde-shell-test-'))
  roots.push(root)
  return root
}

afterEach(() => {
  vi.mocked(fs.realpathSync).mockReset()
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

it('checks the physical asset path before reading a file', () => {
  const root = fixture()
  fs.writeFileSync(join(root, 'app.js'), 'fixture')
  const physicalRoot = join(root, 'physical-build')
  fs.mkdirSync(physicalRoot)
  vi.mocked(fs.realpathSync).mockImplementation((path) =>
    path === root ? physicalRoot : String(path),
  )
  expect(resolveStaticDistFile(root, 'app.js')).toBeUndefined()
})

it('serves encoded asset names once and accepts dot-prefixed directory names', async () => {
  const root = fixture()
  fs.mkdirSync(join(root, '..assets'))
  for (const name of ['my icon.svg', 'my%20icon.svg']) {
    fs.writeFileSync(join(root, '..assets', name), name)
  }
  const shell = await startInteractiveE1Shell({ page: 'demo', distDir: root, port: 0 })
  try {
    for (const name of ['my icon.svg', 'my%20icon.svg']) {
      const res = await fetch(
        new URL(shell.pagePath + '..assets/' + encodeURIComponent(name), shell.url),
      )
      expect(await res.text()).toBe(name)
    }
    expect((await fetch(new URL(shell.pagePath, shell.url))).status).toBe(404)
  } finally {
    await shell.close()
  }
})

it('returns a usable IPv6 URL', async () => {
  const shell = await startInteractiveE1Shell({
    page: 'demo',
    distDir: fixture(),
    port: 0,
    host: '::1',
  })
  try {
    expect((await fetch(shell.url)).status).toBe(200)
  } finally {
    await shell.close()
  }
})

// The shim takes Chrome's launch arguments and drives the public HTTP interface.
function child(root: string, source: string) {
  const path = join(root, 'browser.cjs')
  fs.writeFileSync(
    path,
    "const base = process.argv.at(-1); const report = new URL('/report', base);\n" +
      'const hold = setInterval(() => {}, 10000); hold.unref();\n' +
      source,
  )
  return { chromePath: path, distDir: root, shellHtml: '', pagePath: '/page/', timeoutMs: 3000 }
}

it('rejects invalid reports and waits for a POST containing an object', async () => {
  const options = child(
    fixture(),
    `
    hold.ref();
    (async () => {
      const statuses = [(await fetch(report)).status];
      for (const body of ['{', '[]', 'false', '"done"', 'null']) {
        statuses.push((await fetch(report, {method:'POST', body})).status);
      }
      await fetch(report, {method:'POST', body:JSON.stringify({statuses})});
    })();
  `,
  )
  await runInHeadlessE1Shell({
    ...options,
    onReport: async (report) => {
      expect(report).toEqual({ statuses: [405, 400, 400, 400, 400, 400] })
    },
  })
})

it('preserves a UTF-8 character split across report chunks', async () => {
  const options = child(
    fixture(),
    `
    hold.ref();
    const req = require('node:http').request(report, {method:'POST'});
    req.write(Buffer.concat([Buffer.from('{"value":"caf'), Buffer.from([0xc3])]));
    fetch(new URL('/continue', base)).then(() => req.end(Buffer.from([0xa9, 34, 125])));
  `,
  )
  await runInHeadlessE1Shell({
    ...options,
    extraRoute: (_path, _request, response) => {
      response.end()
      return true
    },
    onReport: async (report) => {
      expect(report).toEqual({ value: 'café' })
    },
  })
})

it('closes the listener and removes the profile after a route rejects', async () => {
  const root = fixture()
  const options = child(
    root,
    `
    require('node:fs').writeFileSync(${JSON.stringify(join(root, 'info'))}, JSON.stringify([
      base, process.argv.find(arg => arg.startsWith('--user-data-dir=')).split('=')[1]
    ]));
    hold.ref();
    fetch(new URL('/route', base));
  `,
  )
  await expect(
    runInHeadlessE1Shell({
      ...options,
      extraRoute: async () => {
        throw new Error('route failed')
      },
      onReport: async () => {},
    }),
  ).rejects.toThrow('route failed')
  const [url, profile] = JSON.parse(fs.readFileSync(join(root, 'info'), 'utf8'))
  expect(fs.existsSync(profile)).toBe(false)
  await expect(fetch(url)).rejects.toThrow()
})

it('reports browser exit before the deadline', async () => {
  const options = child(fixture(), 'process.exit(17)')
  await expect(
    runInHeadlessE1Shell({ ...options, timeoutMs: 700, onReport: async () => {} }),
  ).rejects.toThrow(/17/)
})

it('applies the deadline while the report callback is pending', async () => {
  const options = child(fixture(), "hold.ref(); fetch(report, {method:'POST', body:'{}'})")
  const rescue = Promise.withResolvers<void>()
  const timer = setTimeout(rescue.resolve, 1800)
  const onReport = vi.fn(() => rescue.promise)
  try {
    await expect(runInHeadlessE1Shell({ ...options, timeoutMs: 700, onReport })).rejects.toThrow(
      'The browser run timed out',
    )
    expect(onReport).toHaveBeenCalledOnce()
  } finally {
    clearTimeout(timer)
    rescue.resolve()
  }
})

it('allows a finished runner to exit within the browser grace period', async () => {
  const options = child(fixture(), "hold.ref(); fetch(report, {method:'POST', body:'{}'})")
  const moduleUrl = new URL('./e1-shell.ts', import.meta.url).href
  const source = `import processes from 'node:child_process';
    import {syncBuiltinESMExports} from 'node:module';
    const spawn = processes.spawn;
    processes.spawn = (script, args, opts) => spawn(process.execPath, [script, ...args], opts);
    syncBuiltinESMExports();
    import {runInHeadlessE1Shell} from ${JSON.stringify(moduleUrl)};
    await runInHeadlessE1Shell({... ${JSON.stringify(options)}, onReport: async () => {}});`
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source], {
    timeout: 3500,
  })
})
