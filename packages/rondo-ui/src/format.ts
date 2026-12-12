/** What a counted thing is called, in singular and plural. */
export interface Noun {
  one: string
  other: string
}

export function nounFor(count: number, noun: Noun): string {
  return count === 1 ? noun.one : noun.other
}

/** "1 row", "12 orders". A bare word gets a plain "s". */
export function plural(count: number, noun: string | Noun): string {
  const named = typeof noun === 'string' ? { one: noun, other: `${noun}s` } : noun
  return `${count.toLocaleString()} ${nounFor(count, named)}`
}

export function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}
