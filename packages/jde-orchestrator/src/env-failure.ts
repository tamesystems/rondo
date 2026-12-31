import { isPlainRecord } from './contract-sim.ts'

const denied =
  /^(?:401|403)(?!\d)|\b(?:401|403|denied|forbidden|unauthori[sz]ed|not authori[sz]ed|not permitted|not allowed|access refused|insufficient (?:access|permissions?|privileges?)|no (?:access|permissions?)|eacces|eperm)\b/i
const timedOut =
  /^(?:408|504)(?!\d)|\b(?:408|504|timed? out|timeout|etimedout|esockettimedout|econnaborted|abort err(?:or)?)\b/i
const errorFields =
  'name message code errorCode status statusCode cause error response errors'.split(' ')

/** @public */
export function classifyFailureKind(value: unknown): 'DENIED' | 'TIMEOUT' | 'FAILED' {
  const seen = new Set<object>()
  let remaining = 512
  let timeout = false
  function visit(item: unknown, depth: number): boolean {
    remaining--
    if (typeof item === 'string' || typeof item === 'number') {
      const text = String(item)
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/[_\s]+/g, ' ')
      timeout ||= timedOut.test(text)
      return denied.test(text)
    }
    if (!item || typeof item !== 'object' || depth === 8 || seen.has(item)) {
      return false
    }
    seen.add(item)
    const own = Reflect.ownKeys(item).slice(0, remaining + 1)
    const inherited = item instanceof Error ? errorFields.filter((k) => k in item) : []
    return [...new Set([...own, ...inherited])].some(
      (key) => key !== 'stack' && remaining > 0 && visit(read(item, key), depth + 1),
    )
  }
  if (visit(value, 0)) {
    return 'DENIED'
  }
  return timeout ? 'TIMEOUT' : 'FAILED'
}

function read(item: object, key: PropertyKey): unknown {
  try {
    const field: unknown = Reflect.get(item, key)
    return field === true ? key : field
  } catch (cause) {
    return cause
  }
}

function stripIdentity(text: string, type: string, id: string): string {
  const esc = (s: string) => s.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')
  const idRe = `(?:${esc(type)}[:/])?${esc(id)}|${esc(type)}`
  return text.replace(new RegExp(`(?<!\\w)["']?(?:${idRe})["']?(?!\\w)`, 'g'), ' ').trim()
}

const notFound =
  /^(?:HTTP 404[: -]*)?(?:(?:the )?(?:udo|object)? *(?:was )?(?:not found|does not exist)|no udo found) *(?:in (?:studio|target environment))?\.?$/i
const isoDate = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?)?$/
const badMsg = /\b(?:50[0-3]|session expired|invalid token|fetch failed)\b/i
const is404 = (v: unknown) => v === 404 || v === '404'
const status = (v: unknown) => is404(v) || (typeof v === 'string' && /^not found$/i.test(v))
const code = (v: unknown) => is404(v) || (typeof v === 'string' && /^(?:udo_)?not_found$/i.test(v))
const isTs = (v: unknown) =>
  typeof v === 'number'
    ? Number.isFinite(v)
    : typeof v === 'string' && isoDate.test(v) && !Number.isNaN(Date.parse(v))
const skipRe =
  /^(?:stack|line|column|sourceURL|original(?:Line|Column)|fileName|lineNumber|columnNumber)$/
const errRe = /^(?:name|message|code|udoType|omwObjectName|status|statusCode)$/

/** @public */
export function isConfirmedNotFoundReply(raw: unknown, type: string, id: string): boolean {
  const phrase = (v: string) => notFound.test(stripIdentity(v, type, id).replace(/\s+/g, ' '))
  if (typeof raw === 'string') {
    return !raw.trim() || phrase(raw)
  }
  const msg = (v: unknown) => typeof v === 'string' && (!v.trim() || phrase(v))
  const suffix = `/${encodeURIComponent(type)}/${encodeURIComponent(id)}`
  const okPath = (v: unknown) =>
    typeof v === 'string' &&
    /^\/[^?#\s]*$/.test(v) &&
    v.endsWith(suffix) &&
    classifyFailureKind(stripIdentity(v, type, id)) === 'FAILED'
  const allowed: Record<string, (v: unknown) => boolean> = {
    message: msg,
    error: msg,
    detail: msg,
    status,
    statusCode: status,
    code,
    errorCode: code,
    udoType: (v) => v === type,
    omwObjectName: (v) => v === id,
    ok: (v) => v === false,
    success: (v) => v === false,
    path: okPath,
    timestamp: isTs,
  }
  return (
    isPlainRecord(raw) &&
    Reflect.ownKeys(raw).every(
      (k) => typeof k === 'string' && Object.hasOwn(allowed, k) && allowed[k]?.(raw[k]),
    ) &&
    [raw.message, raw.error, raw.detail].some((v) => typeof v === 'string' && v.trim())
  )
}

/** @public */
export function isConfirmedNotFoundError(error: unknown, type: string, id: string): boolean {
  if (!(error instanceof Error) || Object.getPrototypeOf(error) !== Error.prototype) {
    return false
  }
  const f = error as Error & Record<string, unknown>
  const stripped = typeof error.message === 'string' ? stripIdentity(error.message, type, id) : ''
  return (
    Reflect.ownKeys(error).every((k) => {
      if (typeof k === 'string' && skipRe.test(k)) {
        return true
      }
      const d = Object.getOwnPropertyDescriptor(error, k)
      return Boolean(
        typeof k === 'string' &&
        errRe.test(k) &&
        d &&
        'value' in d &&
        (!k.startsWith('status') || is404(d.value)),
      )
    }) &&
    error.name === 'Error' &&
    f.code === 'UDO_NOT_FOUND' &&
    f.udoType === type &&
    f.omwObjectName === id &&
    error.cause === undefined &&
    typeof error.message === 'string' &&
    !badMsg.test(stripped) &&
    classifyFailureKind(stripped) === 'FAILED'
  )
}
