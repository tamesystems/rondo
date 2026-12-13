import { css, on, type Handle, type RemixNode } from 'remix/component'

import { Field, describedBy, type SelectOption } from './Field.tsx'
import { Icon } from './icons.tsx'
import { requestRender } from './render.ts'
import { color, elevation, input, muted, typeScale, zIndex } from './styles.ts'

export interface LookupFieldProps {
  id: string
  label: string
  value: string
  options: readonly SelectOption[]
  placeholder?: string | undefined
  hint?: string | undefined
  error?: string | undefined
  disabled?: boolean | undefined
  onChange: (value: string) => void
  /** Optional live async lookup (e.g., querying a JD Edwards read-only orchestration as you type). */
  onSearch?: ((query: string) => Promise<readonly SelectOption[]>) | undefined
}

const MAX_VISIBLE_OPTIONS = 50

function filterOptions(options: readonly SelectOption[], query: string): readonly SelectOption[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') {
    return options
  }
  return options.filter(
    (opt) => opt.label.toLowerCase().includes(needle) || opt.value.toLowerCase().includes(needle),
  )
}

function labelForValue(options: readonly SelectOption[], value: string): string {
  const match = options.find((opt) => opt.value === value)
  return match ? match.label : value
}

interface LookupState {
  open: boolean
  query: string
  activeIndex: number
  searching: boolean
  searchError: string | undefined
  remoteOptions: readonly SelectOption[] | undefined
  searchSeq: number
  debounceTimer: ReturnType<typeof setTimeout> | undefined
}

function renderListbox(options: {
  readonly listId: string
  readonly shown: readonly SelectOption[]
  readonly totalMatches: number
  readonly activeIndex: number
  readonly searching: boolean
  readonly searchError: string | undefined
  readonly selectedValue: string
  readonly onPick: (opt: SelectOption) => void
}): RemixNode {
  const {
    listId,
    shown,
    totalMatches,
    activeIndex,
    searching,
    searchError,
    selectedValue,
    onPick,
  } = options
  const extra = totalMatches - shown.length
  return (
    <div id={listId} role="listbox" mix={listbox}>
      {searching ? (
        <div mix={statusRow}>
          <Icon name="loader" size={14} />
          <span>Searching JD Edwards…</span>
        </div>
      ) : null}
      {searchError ? <div mix={errorRow}>{searchError}</div> : null}
      {!searching && !searchError && shown.length === 0 ? (
        <div mix={[muted, statusRow]}>No matching entries found.</div>
      ) : null}
      {shown.map((opt, idx) => {
        const active = idx === activeIndex
        const selected = opt.value === selectedValue
        return (
          <button
            key={opt.value}
            id={`${listId}-opt-${idx}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={selected}
            mix={[
              optionBtn,
              active ? optionActive : undefined,
              selected ? optionSelected : undefined,
              on('mousedown', (event) => {
                event.preventDefault()
                onPick(opt)
              }),
            ]}
          >
            <span mix={optionLabel}>{opt.label}</span>
            {opt.label !== opt.value ? <span mix={optionCode}>{opt.value}</span> : null}
          </button>
        )
      })}
      {extra > 0 ? (
        <div mix={[muted, statusRow]}>{`+${extra} more matches — keep typing to narrow`}</div>
      ) : null}
    </div>
  )
}

function handleLookupKey(
  event: KeyboardEvent,
  st: LookupState,
  listId: string,
  shown: readonly SelectOption[],
  pickOption: (opt: SelectOption) => void,
  render: () => void,
): void {
  if (event.key === 'Escape') {
    if (st.open) {
      event.stopPropagation()
    }
    st.open = false
    st.query = ''
    render()
    return
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    st.open = true
    const delta = event.key === 'ArrowDown' ? 1 : -1
    st.activeIndex = shown.length > 0 ? (st.activeIndex + delta + shown.length) % shown.length : 0
    render()
    queueMicrotask(() => {
      document.getElementById(`${listId}-opt-${st.activeIndex}`)?.scrollIntoView?.({
        block: 'nearest',
      })
    })
    return
  }
  const activeOpt = shown[st.activeIndex]
  if (event.key === 'Enter' && st.open && activeOpt !== undefined) {
    event.preventDefault()
    pickOption(activeOpt)
  }
}

function scheduleRemoteSearch(
  st: LookupState,
  term: string,
  onSearch: LookupFieldProps['onSearch'],
  render: () => void,
): void {
  if (onSearch === undefined) {
    return
  }
  if (st.debounceTimer !== undefined) {
    clearTimeout(st.debounceTimer)
    st.debounceTimer = undefined
  }
  const seq = ++st.searchSeq
  st.searching = true
  st.searchError = undefined
  render()
  st.debounceTimer = setTimeout(() => {
    void onSearch(term)
      .then((results) => {
        if (seq !== st.searchSeq) {
          return
        }
        st.remoteOptions = results
        st.searching = false
        st.activeIndex = 0
        render()
      })
      .catch((caught: unknown) => {
        if (seq !== st.searchSeq) {
          return
        }
        st.searching = false
        st.searchError = caught instanceof Error ? caught.message : String(caught)
        render()
      })
  }, 160)
}

function renderClearButton(label: string, visible: boolean, onClear: () => void): RemixNode {
  if (!visible) {
    return null
  }
  return (
    <button
      type="button"
      aria-label={`Clear ${label}`}
      mix={[
        clearBtn,
        on('mousedown', (event) => {
          event.preventDefault()
        }),
        on('click', () => {
          onClear()
        }),
      ]}
    >
      <Icon name="x" size={13} />
    </button>
  )
}

/** Searchable type-ahead combobox for large JDE master-data lookups (Customers, Items, Branches). */
export function LookupField(handle: Handle<LookupFieldProps>) {
  const st: LookupState = {
    open: false,
    query: '',
    activeIndex: 0,
    searching: false,
    searchError: undefined,
    remoteOptions: undefined,
    searchSeq: 0,
    debounceTimer: undefined,
  }
  const render = () => requestRender(handle)

  handle.signal.addEventListener(
    'abort',
    () => {
      if (st.debounceTimer !== undefined) {
        clearTimeout(st.debounceTimer)
      }
    },
    { once: true },
  )

  return () => {
    const { id, label, value, options, placeholder, hint, error, disabled, onChange, onSearch } =
      handle.props
    const sourceOptions = st.remoteOptions ?? options
    const filtered = onSearch ? sourceOptions : filterOptions(sourceOptions, st.query)
    const shown = filtered.slice(0, MAX_VISIBLE_OPTIONS)
    const displayText = st.open ? st.query : labelForValue(sourceOptions, value)
    const listId = `${id}-listbox`

    const pickOption = (opt: SelectOption) => {
      st.open = false
      st.query = ''
      st.activeIndex = 0
      onChange(opt.value)
      render()
    }

    return (
      <Field id={id} label={label} hint={hint} error={error}>
        <div mix={wrap}>
          <div mix={inputRow}>
            <span mix={leadIcon}>
              <Icon name="search" size={14} />
            </span>
            <input
              id={id}
              type="text"
              role="combobox"
              aria-expanded={st.open}
              aria-controls={listId}
              aria-activedescendant={
                st.open && shown[st.activeIndex] !== undefined
                  ? `${listId}-opt-${st.activeIndex}`
                  : undefined
              }
              aria-autocomplete="list"
              aria-invalid={error ? 'true' : undefined}
              aria-describedby={describedBy(id, hint, error)}
              value={displayText}
              placeholder={placeholder ?? 'Type to search…'}
              disabled={disabled}
              mix={[
                input,
                comboInput,
                error ? errorBorder : undefined,
                on('focus', () => {
                  if (disabled) {
                    return
                  }
                  st.open = true
                  st.query = ''
                  st.activeIndex = 0
                  if (onSearch && st.remoteOptions === undefined) {
                    scheduleRemoteSearch(st, '', onSearch, render)
                  } else {
                    render()
                  }
                }),
                on('blur', () => {
                  st.open = false
                  st.query = ''
                  if (st.debounceTimer !== undefined) {
                    clearTimeout(st.debounceTimer)
                    st.debounceTimer = undefined
                  }
                  st.searchSeq += 1
                  st.searching = false
                  render()
                }),
                on('input', (event) => {
                  st.open = true
                  st.query = event.currentTarget.value
                  st.activeIndex = 0
                  if (onSearch) {
                    scheduleRemoteSearch(st, st.query, onSearch, render)
                  } else {
                    render()
                  }
                }),
                on('keydown', (event) =>
                  handleLookupKey(event, st, listId, shown, pickOption, render),
                ),
              ]}
            />
            {renderClearButton(label, value !== '' && !disabled, () => {
              st.open = false
              st.query = ''
              onChange('')
              render()
            })}
          </div>
          {st.open && !disabled
            ? renderListbox({
                listId,
                shown,
                totalMatches: filtered.length,
                activeIndex: st.activeIndex,
                searching: st.searching,
                searchError: st.searchError,
                selectedValue: value,
                onPick: pickOption,
              })
            : null}
        </div>
      </Field>
    )
  }
}

const wrap = css({ position: 'relative', minWidth: 0 })
const inputRow = css({ position: 'relative', display: 'flex', alignItems: 'center' })
const leadIcon = css({
  position: 'absolute',
  left: '10px',
  display: 'inline-flex',
  color: color.textSecondary,
  pointerEvents: 'none',
})
const comboInput = css({ paddingLeft: '30px', paddingRight: '30px' })
const errorBorder = css({ borderColor: color.danger })
const clearBtn = css({
  position: 'absolute',
  right: '6px',
  appearance: 'none',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  width: '24px',
  height: '24px',
  borderRadius: '4px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle, color: color.text },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const listbox = css({
  position: 'absolute',
  zIndex: zIndex.dropdown,
  top: 'calc(100% + 4px)',
  left: 0,
  right: 0,
  maxHeight: '240px',
  overflowY: 'auto',
  background: color.surface,
  border: `1px solid ${color.borderStrong}`,
  borderRadius: '6px',
  boxShadow: elevation.md,
  padding: '4px',
  display: 'grid',
  gap: '2px',
})
const optionBtn = css({
  appearance: 'none',
  border: 'none',
  background: 'transparent',
  width: '100%',
  textAlign: 'left',
  padding: '7px 10px',
  borderRadius: '4px',
  fontFamily: 'inherit',
  fontSize: typeScale.sm,
  color: color.text,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle },
})
const optionActive = css({ background: color.brandTint, color: color.brand })
const optionSelected = css({ fontWeight: 600 })
const optionLabel = css({
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
})
const optionCode = css({
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  flexShrink: 0,
})
const statusRow = css({
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  padding: '8px 10px',
  fontSize: typeScale.xs,
})
const errorRow = css({
  padding: '8px 10px',
  fontSize: typeScale.xs,
  color: color.dangerText,
  background: color.dangerTint,
  borderRadius: '4px',
})
