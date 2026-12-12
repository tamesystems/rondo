import { describe, expect, it } from 'vite-plus/test'

import { findPackageProblems } from './classic-page.ts'

const build = ['home.html', 'favicon.svg', 'assets/index-CbvxzYLw.js']

describe('Classic Page package', () => {
  it('accepts a build with home.html at the root and listed file types', () => {
    expect(findPackageProblems(build)).toEqual([])
  })

  it.each([
    ['no entry file', ['index.html'], /home\.html must be at the root/],
    ['a nested entry file', ['dist/home.html'], /home\.html must be at the root/],
    ['an unlisted extension', [...build, 'manifest.json'], /\.json isn't on the default list/],
    ['two extensions', [...build, 'main.abc.js'], /one extension/],
    ['a colon', [...build, 'a:b.js'], /semicolon or colon/],
  ])('rejects %s', (_, paths, message) => {
    expect(findPackageProblems(paths).join('\n')).toMatch(message)
  })
})
