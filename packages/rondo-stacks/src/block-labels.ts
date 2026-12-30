import type { StackBlock } from './spec.ts'

/** Canonical plain labels shared by runtimes and Studio for every handwritten `StackBlock` kind. */
export const STACK_BLOCK_KIND_LABELS: Readonly<{ readonly [K in StackBlock['kind']]: string }> = {
  banner: 'Notice Banner',
  progress: 'Progress',
  section: 'Section',
  split: 'Two Columns',
  tabs: 'Tabs',
  form: 'Form',
  facts: 'Facts',
  metrics: 'Summary Metrics',
  table: 'Table',
  actions: 'Action Bar',
  rawResponse: 'Reply Details',
  fileUpload: 'File Upload',
  chart: 'Summary Chart',
  attachments: 'Notes & Attachments',
  decisionBar: 'Approval Decision Bar',
}

export function blockKindLabel(kind: StackBlock['kind']): string {
  return STACK_BLOCK_KIND_LABELS[kind]
}
