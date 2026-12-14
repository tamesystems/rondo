/** @jsxImportSource react */
import { useEffect, useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

import {
  formatDisplayValue,
  validateEditableCell,
  type EvalContext,
  type StackBlock,
  type TableColumnSpec,
} from '@tamesystems/rondo-stacks/core'

import { NativeTextField, QuantityField, SelectControl } from './inputs.tsx'
import { FullWidthActions, NativeButton, Notice } from './primitives.tsx'
import { handheldMetrics as m } from './theme.tsx'
import { TaskSheet } from './workflow.tsx'

export interface NativeRowEditTarget {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly rowIndex: number
  readonly row: Readonly<Record<string, unknown>>
}

export interface NativeRowEditorSheetProps {
  readonly target: NativeRowEditTarget | undefined
  readonly ctx: EvalContext
  readonly busy: boolean
  readonly onClose: () => void
  readonly onSave: (
    block: Extract<StackBlock, { kind: 'table' }>,
    rowIndex: number,
    updates: Readonly<Record<string, unknown>>,
  ) => void
  readonly onDelete?: (block: Extract<StackBlock, { kind: 'table' }>, rowIndex: number) => void
}

function editableColumnsOf(
  block: Extract<StackBlock, { kind: 'table' }>,
): readonly TableColumnSpec[] {
  return block.columns.filter(
    (col) => col.editable === true && col.formula === undefined && col.template === undefined,
  )
}

function buildInitialDraft(
  columns: readonly TableColumnSpec[],
  row: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const col of columns) {
    out[col.key] = formatDisplayValue(row[col.key])
  }
  return out
}

function renderEditableColumnInput(options: {
  readonly col: TableColumnSpec
  readonly value: string
  readonly error: string | undefined
  readonly busy: boolean
  readonly onChange: (next: string) => void
}): ReactNode {
  const { col, value, error, busy, onChange } = options
  if (col.editType === 'select' && col.editOptions && col.editOptions.length > 0) {
    return (
      <SelectControl
        key={col.key}
        disabled={busy}
        error={error}
        label={col.label}
        onChange={onChange}
        options={col.editOptions.map((opt) => ({ value: opt.value, label: opt.label }))}
        required={col.required}
        testID={`row-editor-field-${col.key}`}
        value={value}
      />
    )
  }
  if (col.editType === 'number') {
    return (
      <QuantityField
        key={col.key}
        editable={!busy}
        error={error}
        label={col.label}
        max={col.max}
        min={col.min}
        onChangeText={onChange}
        required={col.required}
        testID={`row-editor-field-${col.key}`}
        value={value}
      />
    )
  }
  return (
    <NativeTextField
      key={col.key}
      editable={!busy}
      error={error}
      label={col.label}
      maxLength={col.maxLength}
      onChangeText={onChange}
      required={col.required}
      testID={`row-editor-field-${col.key}`}
      value={value}
    />
  )
}

/**
 * In-place form-sheet row editor for staged handheld table rows.
 * Reuses `TableColumnSpec` validation (`validateEditableCell`) without navigating cards or losing scroll/tab state.
 */
export function NativeRowEditorSheet({
  target,
  ctx,
  busy,
  onClose,
  onSave,
  onDelete,
}: NativeRowEditorSheetProps) {
  const columns = target ? editableColumnsOf(target.block) : []
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    if (target === undefined) {
      setDraft({})
      setErrors({})
      return
    }
    setDraft(buildInitialDraft(editableColumnsOf(target.block), target.row))
    setErrors({})
  }, [target])

  const handleSave = () => {
    if (target === undefined) {
      return
    }
    const rowCtx: EvalContext = { ...ctx, item: { ...target.row, ...draft } }
    const nextErrors: Record<string, string> = {}
    for (const col of columns) {
      const msg = validateEditableCell(col, draft[col.key] ?? '', rowCtx)
      if (msg !== undefined) {
        nextErrors[col.key] = msg
      }
    }
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors)
      return
    }
    onSave(target.block, target.rowIndex, draft)
    onClose()
  }

  return (
    <TaskSheet
      onClose={onClose}
      open={target !== undefined}
      subtitle={target ? `Row ${target.rowIndex + 1}` : undefined}
      testID="native-row-editor-sheet"
      title={target ? `Edit ${target.block.title || 'Line'}` : ''}
    >
      <View style={styles.body}>
        {Object.keys(errors).length > 0 ? (
          <Notice message="Check the highlighted fields before saving." tone="danger" />
        ) : null}
        {columns.map((col) =>
          renderEditableColumnInput({
            col,
            value: draft[col.key] ?? '',
            error: errors[col.key],
            busy,
            onChange: (next) => {
              setDraft((prev) => ({ ...prev, [col.key]: next }))
              if (col.key in errors) {
                setErrors((prev) => {
                  const copy = { ...prev }
                  delete copy[col.key]
                  return copy
                })
              }
            },
          }),
        )}
        <FullWidthActions>
          <NativeButton
            disabled={busy}
            fullWidth
            label="Save Line"
            onPress={handleSave}
            testID="row-editor-save"
            variant="filled"
          />
          {target && target.block.allowDeleteRow === true && onDelete !== undefined ? (
            <NativeButton
              disabled={busy}
              fullWidth
              label="Remove Line"
              onPress={() => {
                onDelete(target.block, target.rowIndex)
                onClose()
              }}
              testID="row-editor-delete"
              variant="danger"
            />
          ) : null}
        </FullWidthActions>
      </View>
    </TaskSheet>
  )
}

const styles = StyleSheet.create({
  body: {
    gap: m.space4,
  },
})
