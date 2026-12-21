import * as IR from './graph-ir.ts'
type S = string
type N = number
type B = boolean
type U = unknown
type Rec = Readonly<Record<S, U>>
type Path = readonly IR.WirePathSegment[]
type WP = readonly IR.WirePatch[]
type C6 = readonly [S, S, S, S, S, S]
export type WatchlistOutputsShape = 'none' | 'array' | 'delimited'
export type WatchlistReturnFieldSpec = Readonly<{ id: S; label: S }>
export type WatchlistReturnRowView = ReturnType<typeof mkWlRow>
export type WatchlistEditorView = ReturnType<typeof readWatchlistEditorModel>
export type ScheduleEditorMode = 'interval' | 'cron'
export type CronDescription =
  | { readonly valid: true; readonly summary: S }
  | { readonly valid: false; readonly error: S }
export type ScheduleEditorView = ReturnType<typeof readScheduleEditorModel>
export type ScheduleModeSwitchPlan = ReturnType<typeof planScheduleModeSwitch>
type WlRow = WatchlistReturnRowView
const w = (s: S) => s.split(' ')
const pairs = (s: S, sep = '|') => s.split(sep).map((e) => e.split(':') as [S, S])
const RET_S =
  'count:Count|warningThreshold:Warning threshold|criticalThreshold:Critical threshold|lastRunTime:Last run time|recordCount:Record count|warningCount:Warning count|criticalCount:Critical count'
export const WATCHLIST_RETURN_FIELDS: readonly WatchlistReturnFieldSpec[] = pairs(RET_S).map(
  ([id, label]) => ({ id, label }),
)
export const CRON_FORMAT_HINT = 'Five or six fields: minute, hour, day of month, month, day of week'
export const CRON_FIELD_COUNT_ERROR =
  "This isn't a valid cron expression. Check the number of fields"
const [WL_S, SCH_S] = [IR.getFamilySchema('watchlist_request'), IR.getFamilySchema('schedule')]
const { readWirePath: rp, schemaFieldPath: fp, buildFieldPatches: bfp, readSchemaField: rf } = IR
const sP = (s: IR.FamilySchema, id: S, r: Rec) =>
  fp(s.fields.find((f) => f.id === id) as IR.FamilyFieldSpec, r)
const isRec = (v: U): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v)
const rs = (v: U) => (typeof v === 'string' ? v : '')
const str = (v: U) => rs(v).trim()
const bl = (v: U) => (typeof v === 'boolean' ? v : undefined)
const num = (v: U) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const at = (r: Rec, p: Path) => rp(r, p).value
const eW = (p: Path) => IR.isWirePathEditable('watchlist_request', IR.formatWirePath(p))
const eS = (p: Path) => IR.isWirePathEditable('schedule', IR.formatWirePath(p))
const WL_S0: Path = ['serviceRequestSteps', 0, 'type']
const WL_FL =
  'watchlistObjectName watchlistName watchlistId forceUpdate outputs watchlistOutputs returnControlIDs application formName version'
const wlBase = (r: Rec): Path => {
  const p = sP(WL_S, 'watchlistId', r)
  const h = !('serviceRequestSteps' in r) && w(WL_FL).some((k) => k in r)
  return p[0] !== 'serviceRequestSteps' || h ? [] : p.slice(0, -1)
}
const canDesc = (r: Rec, p: Path) =>
  p.slice(1).every((seg, i) => {
    const c = rp(r, p.slice(0, i + 1))
    return !c.present || (typeof seg === 'number' ? Array.isArray(c.value) : isRec(c.value))
  })
const WL_SEED: IR.WirePatch = { op: 'set', path: WL_S0, value: 'watchlistRequest' }
const seedWl = (r: Rec, p: Path): WP =>
  p[0] === 'serviceRequestSteps' && !rp(r, WL_S0).present ? [WL_SEED] : []
const ppWl = (r: Rec, p: Path, v: U, clr = false): WP => {
  const c = canDesc(r, p) ? rp(r, p) : undefined
  if (!c || clr) {
    return c?.present ? [{ op: 'clear', path: p }] : []
  }
  const same = c.present && !IR.diffWireTrees(c.value, v).length
  return same ? [] : [...seedWl(r, p), { op: 'set', path: p, value: v }]
}
const ID_K = w('id output controlID controlId field returnControlID key')
const varKey = (r: Rec): S =>
  w('variableName name variable alias').find((k) => k in r) ??
  ('output' in r ? 'variableName' : undefined) ??
  ('controlID' in r || 'controlId' in r ? 'variable' : 'name')
type SavedRet = Readonly<{ id: S; variableName: S; rawIndex: N | undefined; wirePath: Path }>
const outLoc = (b: Path, e: Rec): readonly [Path, WatchlistOutputsShape] => {
  const k = w('outputs watchlistOutputs returnControlIDs').find((x) => Array.isArray(e[x]))
  if (k) {
    return [[...b, k], 'array']
  }
  const d = typeof e['returnControlIDs'] === 'string'
  return [[...b, d ? 'returnControlIDs' : 'outputs'], d ? 'delimited' : 'none']
}
const splitIds = (s: S) => s.split(/[|,]/).flatMap((x) => (x.trim() ? [x.trim()] : []))
const readArrRet = (it: U, rawIndex: N, p: Path): SavedRet | undefined => {
  const wirePath: Path = [...p, rawIndex]
  const sId = typeof it === 'string' ? it.trim() : ''
  const id = sId || (isRec(it) ? str(it[ID_K.find((k) => k in it) ?? 'id']) : '')
  const variableName = !sId && isRec(it) ? str(it[varKey(it)]) : ''
  return id ? { id, variableName, rawIndex, wirePath } : undefined
}
const readSavedRets = (r: Rec, p: Path, sh: WatchlistOutputsShape): SavedRet[] => {
  const val = at(r, p)
  const mk = (id: S): SavedRet => ({ id, variableName: '', rawIndex: undefined, wirePath: p })
  if (sh === 'delimited') {
    return splitIds(rs(val)).map(mk)
  }
  const xs = Array.isArray(val) ? (val as U[]) : []
  return xs.flatMap((it, ri) => [readArrRet(it, ri, p)].filter((x) => x !== undefined))
}
const mkWlRow = (id: S, label: S, isCustom: B, h?: SavedRet) => {
  const a = { id, label, selected: h !== undefined, variableName: h?.variableName ?? '' }
  return { ...a, isCustom, rawIndex: h?.rawIndex, wirePath: h?.wirePath }
}
const buildWlRows = (saved: readonly SavedRet[]): readonly WlRow[] => {
  const byId = new Map(saved.map((e) => [e.id, e]))
  const nIds = new Set(WATCHLIST_RETURN_FIELDS.map((f) => f.id))
  const nR = WATCHLIST_RETURN_FIELDS.map((f) => mkWlRow(f.id, f.label, false, byId.get(f.id)))
  const cR = saved.filter((e) => !nIds.has(e.id)).map((e) => mkWlRow(e.id, e.id, true, e))
  return [...nR, ...cR]
}
/** Reads a pure, lossless Watchlist Request (`SREQ/WATCHLISTS`) view resolved via FamilySchema. */
export function readWatchlistEditorModel(raw: Rec) {
  const [basePath, wP] = [wlBase(raw), sP(WL_S, 'watchlistId', raw)]
  const ps = w('forceUpdate application formName version').map((k) => sP(WL_S, k, raw))
  const [fP, aP, fmP, vP] = ps as [Path, Path, Path, Path]
  const rawBase = at(raw, basePath)
  const [outputsPath, outputsShape] = outLoc(basePath, isRec(rawBase) ? rawBase : {})
  const returns = buildWlRows(readSavedRets(raw, outputsPath, outputsShape))
  const wF = (k: S) => rf(WL_S, raw, k)
  const ef1 = { watchlistId: eW(wP), forceUpdate: eW(fP), application: eW(aP) }
  const editableFlags = { ...ef1, formName: eW(fmP), version: eW(vP) }
  const g1 = { isFlat: basePath.length === 0, basePath, watchlistId: str(wF('watchlistId')) }
  const g2 = { watchlistIdPath: wP, forceUpdate: bl(wF('forceUpdate')), forceUpdatePath: fP }
  const g3 = { application: str(wF('application')), formName: str(wF('formName')) }
  const g4 = { version: str(wF('version')), outputsPath, outputsShape, returns, editableFlags }
  return { ...g1, ...g2, ...g3, ...g4, supportsVariableNames: outputsShape !== 'delimited' }
}
export function patchWatchlistId(r: Rec, v: S | undefined): WP {
  const p = sP(WL_S, 'watchlistId', r)
  const c = canDesc(r, p) ? rp(r, p) : undefined
  return !c || (!v && !c.present) ? [] : bfp(WL_S, r, 'watchlistId', v)
}
export const patchWatchlistForceUpdate = (r: Rec, v: B | undefined): WP =>
  canDesc(r, sP(WL_S, 'forceUpdate', r)) ? bfp(WL_S, r, 'forceUpdate', v) : []
const newRetRow = (arr: U, id: S, vn: S): Rec => {
  const f = Array.isArray(arr) ? (arr as U[]).find(isRec) : undefined
  if (f && 'output' in f) {
    return { output: id, variableName: vn }
  }
  const ctl = f && ('controlID' in f || 'controlId' in f)
  return ctl ? { controlID: id, variable: vn } : { id, name: vn }
}
const editRetRow = (r: Rec, h: WlRow, val: S | undefined): WP => {
  const wp = h.wirePath as Path
  const cur = at(r, wp)
  if (typeof cur === 'string') {
    return val ? ppWl(r, wp, { id: h.id, name: val }) : []
  }
  return isRec(cur) ? ppWl(r, [...wp, varKey(cur)], val, val === undefined) : []
}
export function patchWatchlistReturnVariable(r: Rec, fieldId: S, val: S | undefined): WP {
  const v = readWatchlistEditorModel(r)
  const h = v.returns.find((x) => x.id === fieldId.trim())
  return v.supportsVariableNames && h?.selected && h.wirePath ? editRetRow(r, h, val) : []
}
const toggleDelim = (r: Rec, p: Path, id: S, sel: B): WP => {
  const [rawS, ids] = [rs(at(r, p)), splitIds(rs(at(r, p)))]
  const next = sel ? [...ids, id] : ids.filter((x) => x !== id)
  const d = rawS.includes(',') && !rawS.includes('|') ? ',' : '|'
  return sel === ids.includes(id) ? [] : ppWl(r, p, next.join(d), next.length === 0)
}
const toggleArr = (r: Rec, p: Path, h: WlRow | undefined, id: S, sel: B, vn?: S): WP => {
  if (!sel) {
    const ix = h?.selected ? h.rawIndex : undefined
    return ix !== undefined ? [{ op: 'delete', path: p, index: ix }] : []
  }
  if (h?.selected) {
    return vn !== undefined && vn !== h.variableName ? editRetRow(r, h, vn) : []
  }
  const cur = at(r, p)
  const [ix, value] = [Array.isArray(cur) ? cur.length : 0, newRetRow(cur, id, vn ?? '')]
  return [...seedWl(r, p), { op: 'insert', path: p, index: ix, value }]
}
export function patchToggleWatchlistReturn(r: Rec, fieldId: S, sel: B, vn?: S): WP {
  const id = fieldId.trim()
  const { outputsPath: p, outputsShape: sh, returns } = readWatchlistEditorModel(r)
  if (!id || sh === 'delimited') {
    return id ? toggleDelim(r, p, id, sel) : []
  }
  const ok = canDesc(r, p) && (!rp(r, p).present || Array.isArray(at(r, p)))
  const h = returns.find((x) => x.id === id)
  return ok ? toggleArr(r, p, h, id, sel, vn) : []
}
const UNIT_S =
  'minute:1 minutes:1 min:1 mins:1 hour:60 hours:60 hr:60 hrs:60 day:1440 days:1440 week:10080 weeks:10080'
const UNIT_M = Object.fromEntries(pairs(UNIT_S, ' ').map(([k, v]) => [k, Number(v)]))
/** Computes intervalMinutes from interval and unit, returning undefined for unknown/absent units. */
export const computeIntervalMinutes = (n: N | undefined, unit: S): N | undefined => {
  const f = UNIT_M[unit.trim().toLowerCase()]
  return n !== undefined && Number.isFinite(n) && n >= 0 && f !== undefined ? n * f : undefined
}
const DOW_N = w('Sunday Monday Tuesday Wednesday Thursday Friday Saturday')
const MONS = 'January February March April May June July August September October November December'
const MON_N = ['', ...w(MONS)]
const idxM = (ks: S, off = 0) => Object.fromEntries(w(ks).map((k, i) => [k, i + off]))
const DOW_M = idxM('sun mon tue wed thu fri sat')
const MON_M = idxM('jan feb mar apr may jun jul aug sep oct nov dec', 1)
type Rule = readonly [S, N, N, B, Readonly<Record<S, N>> | undefined]
const R_MAPS: Readonly<Record<S, Readonly<Record<S, N>>>> = { M: MON_M, D: DOW_M }
const R_S =
  'second:0:59:0|minute:0:59:0|hour:0:23:0|day of month:1:31:1|month:1:12:0:M|day of week:0:7:1:D'
const R6: readonly Rule[] = R_S.split('|').map((e) => {
  const [l, a, b, q, m] = e.split(':') as [S, S, S, S, S | undefined]
  return [l, Number(a), Number(b), q === '1', m ? R_MAPS[m] : undefined]
})
const pad2 = (n: N) => String(n).padStart(2, '0')
const wild = (f: S) => f === '*' || f === '?'
const numOf = (f: S) => (/^\d+$/.test(f) ? Number(f) : undefined)
const stepOf = (f: S) => (/^(?:\*|0)\/(\d+)$/.test(f) ? Number(f.split('/')[1]) : undefined)
const every = (n: N, u: S) => (n === 1 ? `Runs every ${u}` : `Runs every ${n} ${u}s`)
const atom = (t: S, r: Rule): N | undefined => {
  const n = numOf(t) ?? r[4]?.[t.toLowerCase()]
  return n !== undefined && n >= r[1] && n <= r[2] ? n : undefined
}
const validSpan = (lhs: S, r: Rule): B => {
  const [x = '', y, ex] = lhs.split('-')
  const [a, b] = [atom(x, r), y === undefined ? undefined : atom(y, r)]
  const ok2 = ex === undefined && a !== undefined && b !== undefined && a <= b
  return y === undefined ? a !== undefined : ok2
}
const validPart = (part: S, r: Rule): B => {
  const [lhs = '', stepRaw, ex] = part.split('/')
  if (!part || part === '*' || ex !== undefined) {
    return part === '*'
  }
  const st = stepRaw === undefined ? undefined : numOf(stepRaw)
  const stOk = st !== undefined && st >= 1 && st <= r[2] && (lhs === '*' || validSpan(lhs, r))
  return stepRaw === undefined ? validSpan(lhs, r) : stOk
}
const validField = (raw: S, r: Rule): B =>
  raw === '?' ? r[3] : !raw.includes('?') && raw.split(',').every((p) => validPart(p, r))
const DOW_S =
  '1-5:on weekdays|1,2,3,4,5:on weekdays|0,6:on weekends|6,0:on weekends|6,7:on weekends|7,6:on weekends'
const DOW_PRE: Readonly<Record<S, S>> = Object.fromEntries(pairs(DOW_S))
const describeDow = (dow: S): S => {
  const n = dow.toLowerCase().replace(/\b(?:sun|mon|tue|wed|thu|fri|sat)\b/g, (k) => `${DOW_M[k]}`)
  const [s, rng] = [numOf(n), /^(\d+)-(\d+)$/.exec(n)]
  if (DOW_PRE[n] || s !== undefined || rng) {
    const rTxt = rng ? `on ${DOW_N[Number(rng[1]) % 7]} through ${DOW_N[Number(rng[2]) % 7]}` : ''
    return DOW_PRE[n] ?? (s !== undefined ? `on ${DOW_N[s % 7] ?? dow}` : rTxt)
  }
  const ls = n.split(',').map(numOf)
  const ok = ls.every((d) => d !== undefined)
  return ok ? `on ${ls.map((d) => DOW_N[(d as N) % 7]).join(', ')}` : `on day-of-week ${dow}`
}
const describeMon = (mon: S) => MON_N[atom(mon, R6[4] as Rule) ?? 0] || `month ${mon}`
const describeHourly = (min: S, hour: S): S | undefined => {
  const [m, hS] = [numOf(min), hour === '*' ? 1 : stepOf(hour)]
  const ok = m !== undefined && hS !== undefined
  return ok ? `${every(hS, 'hour')}${m ? ` at minute ${m}` : ''}` : undefined
}
const describePeriodic = (sec: S, min: S, hour: S): S | undefined => {
  const [sS, mS] = [stepOf(sec), min === '*' ? 1 : stepOf(min)]
  if (sS !== undefined && wild(min) && wild(hour)) {
    return every(sS, 'second')
  }
  const sub = wild(hour) && mS !== undefined ? every(mS, 'minute') : describeHourly(min, hour)
  return sec === '0' ? sub : undefined
}
const describeFixed = (t: S, dom: S, mon: S, dow: S): S => {
  const [wD, wM, wW] = [wild(dom), wild(mon), wild(dow)]
  if (wD && wM) {
    return wW ? `Runs every day at ${t}` : `Runs at ${t} ${describeDow(dow)}`
  }
  if (!wD && wW) {
    return `Runs at ${t} on day ${dom} of ${wM ? 'every month' : describeMon(mon)}`
  }
  const inM = `Runs every day at ${t} in ${describeMon(mon)}`
  return wD && wW ? inM : `Runs at ${t} (${dom} ${mon} ${dow})`
}
const fixedTimeStr = (s: S, m: S, h: S) => {
  const [sN, mN, hN] = [numOf(s), numOf(m), numOf(h)]
  const ok = sN !== undefined && mN !== undefined && hN !== undefined
  return ok ? `${pad2(hN)}:${pad2(mN)}${sN ? `:${pad2(sN)}` : ''}` : undefined
}
const formatCronSummary = (fs: readonly S[]): S => {
  const [sec, min, hour, dom, mon, dow] = (fs.length === 6 ? fs : ['0', ...fs]) as C6
  const p = wild(dom) && wild(mon) && wild(dow) ? describePeriodic(sec, min, hour) : undefined
  const t = p ? undefined : fixedTimeStr(sec, min, hour)
  return p ?? (t ? describeFixed(t, dom, mon, dow) : `Runs on cron schedule ${fs.join(' ')}`)
}
/** Validates a 5-field or 6-field cron expression and returns a deterministic plain-English readback. */
export function describeCronExpression(expr: S): CronDescription {
  const fs = expr.trim().split(/\s+/).filter(Boolean)
  if (fs.length !== 5 && fs.length !== 6) {
    return { valid: false, error: CRON_FIELD_COUNT_ERROR }
  }
  const rules = fs.length === 6 ? R6 : R6.slice(1)
  const bad = rules.findIndex((r, i) => !validField(fs[i] ?? '', r))
  const err = bad >= 0 ? `Invalid ${rules[bad]?.[0] ?? 'cron'} field "${fs[bad] ?? ''}"` : ''
  return err ? { valid: false, error: err } : { valid: true, summary: formatCronSummary(fs) }
}
const schLbl = (m: ScheduleEditorMode): S => (m === 'cron' ? 'Cron expression' : 'Every…')
const uStr = (v: U) => IR.openDomainToString(v as IR.OpenDomainValue | undefined).trim()
/** Reads a pure, lossless Schedule (`SCHEDULE`) view resolved via FamilySchema. */
export function readScheduleEditorModel(raw: Rec) {
  const sF = (k: S) => rf(SCH_S, raw, k)
  const [cP, cronString] = [sP(SCH_S, 'cronString', raw), rs(sF('cronString'))]
  const [interval, intervalMinutes] = [num(sF('interval')), num(sF('intervalMinutes'))]
  const [intervalType, cronEnabled] = [uStr(sF('intervalType')), bl(sF('cronEnabled'))]
  const computedIntervalMinutes = computeIntervalMinutes(interval, intervalType)
  const mins = intervalMinutes ?? computedIntervalMinutes
  const intervalSummary = mins && mins > 0 ? every(mins, 'minute') : ''
  const cronDescription = cronString.trim() ? describeCronExpression(cronString) : undefined
  const isC = cronEnabled === true || (cronEnabled === undefined && cronString.trim() !== '')
  const mode: ScheduleEditorMode = isC ? 'cron' : 'interval'
  const eF = (k: S) => eS([k])
  const eT = IR.isWirePathVerified('schedule', 'intervalType') && eF('intervalType')
  const ef1 = { interval: eF('interval'), intervalType: eT, intervalMinutes: false }
  const ef2 = { cronString: eS(cP), cronEnabled: eF('cronEnabled') }
  const editableFlags = { ...ef1, ...ef2, orchestrationName: eF('orchestrationName') }
  const g1 = { mode, interval, intervalType, intervalMinutes, computedIntervalMinutes }
  const g2 = { intervalSummary, cronString, cronStringPath: cP, cronEnabled, cronDescription }
  return { ...g1, ...g2, orchestrationName: str(sF('orchestrationName')), editableFlags }
}
export function patchScheduleInterval(raw: Rec, nextInterval: N | undefined): WP {
  const next = num(nextInterval)
  const [intP, unit] = [bfp(SCH_S, raw, 'interval', next), uStr(rf(SCH_S, raw, 'intervalType'))]
  const comp = next !== undefined ? computeIntervalMinutes(next, unit) : undefined
  const need = comp !== undefined || next === undefined || intP.length > 0
  return need ? [...intP, ...bfp(SCH_S, raw, 'intervalMinutes', comp)] : []
}
export function patchScheduleCronString(raw: Rec, nextCron: S | undefined): WP {
  const c = rp(raw, sP(SCH_S, 'cronString', raw))
  return !nextCron && !c.present ? [] : bfp(SCH_S, raw, 'cronString', nextCron)
}
/** Plans a Schedule mode switch between interval (Every…) and cron (Cron expression) with confirmation metadata. */
export function planScheduleModeSwitch(raw: Rec, nextMode: ScheduleEditorMode) {
  const v = readScheduleEditorModel(raw)
  const [currentLabel, nextLabel] = [schLbl(v.mode), schLbl(nextMode)]
  const base = { currentMode: v.mode, nextMode, currentLabel, nextLabel }
  const mk = (needsConfirmation: B, msg: S, patches: WP) => {
    const discardSummary = needsConfirmation ? msg : ''
    return { ...base, needsConfirmation, discardSummary, patches }
  }
  if (v.mode === nextMode) {
    return mk(false, '', [])
  }
  const [b, u] = [(k: S, x: U) => bfp(SCH_S, raw, k, x), undefined]
  if (nextMode === 'cron') {
    const has = v.interval !== undefined || (v.intervalMinutes ?? 0) > 0
    const ps = [...b('cronEnabled', true), ...b('interval', u), ...b('intervalMinutes', u)]
    return mk(has, 'The interval schedule settings will be removed', ps)
  }
  const has = v.cronString.trim() !== ''
  const ceP = rp(raw, ['cronEnabled']).present ? b('cronEnabled', false) : []
  const ps = [...ceP, ...patchScheduleCronString(raw, u)]
  return mk(has, 'The saved cron expression will be removed', ps)
}
