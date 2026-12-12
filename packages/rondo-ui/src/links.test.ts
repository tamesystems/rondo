import { describe, expect, it } from 'vite-plus/test'

import { webLink } from './links.ts'

describe('webLink', () => {
  it.each([
    ['https://x.example/a', 'https://x.example/a'],
    ['  http://x.example  ', 'http://x.example'],
    ['/files/template.xlsx', '/files/template.xlsx'],
  ])('keeps %s', (text, expected) => {
    expect(webLink(text)).toBe(expected)
  })

  it.each([
    [''],
    ['   '],
    ['javascript:alert(1)'],
    ['JAVASCRIPT:alert(1)'],
    ['data:text/html,x'],
    ['vbscript:x'],
  ])('refuses %j', (text) => {
    expect(webLink(text)).toBeUndefined()
  })
})
