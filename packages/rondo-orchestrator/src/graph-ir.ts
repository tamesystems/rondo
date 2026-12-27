import { isWirePathEditable as isStaticSchemaWirePathEditable } from '@tamesystems/jde-orchestrator'
import type { StudioComponentId } from '@tamesystems/jde-orchestrator/studio'

import { isWirePathEditable as isEvidenceWirePathEditable } from './wire-evidence-registry.ts'

export {
  MASKED_SERVER_SECRET_LABEL,
  ORCHESTRATION_INPUT_TYPES,
  ORCHESTRATION_SYSTEM_VALUES,
  STEP_KIND_TABLE,
  STUDIO_FAMILY_SCHEMAS,
  UNVERIFIED_WIRE_SPELLINGS,
  applyWirePatch,
  applyWirePatches,
  buildFieldPatches,
  buildHeaderPatches,
  computeSourceFingerprint,
  diffOrchestrationDocuments,
  diffOrchestrationToPatches,
  diffWireTrees,
  extractEffectiveOrchestrationOutputs,
  extractKeptAsSavedEntries,
  formatWirePath,
  fromNativeStepDiscriminator,
  getFamilySchema,
  getStepKindSpec,
  isMaskedServerSecret,
  isValidNativeWireStepType,
  isWirePathKnown,
  isWirePathVerified,
  lintOrchestrationDocument,
  openDomainToString,
  parseOpenDomain,
  parseOrchestrationMetadata,
  readSchemaField,
  readWirePath,
  schemaFieldPath,
  serializeOrchestrationMetadata,
  toNativeStepDiscriminator,
  walkOrchestrationSteps,
  type FamilyFieldEditorHint,
  type FamilyFieldSpec,
  type FamilySchema,
  type FieldEffectAnnotation,
  type FieldValueCodec,
  type KeptAsSavedEntry,
  type NativeStepDiscriminator,
  type NativeWireStepType,
  type OpenDomainValue,
  type OrchestrationDataType,
  type OrchestrationDiffEntry,
  type OrchestrationDiffKind,
  type OrchestrationDocument,
  type OrchestrationInputSpec,
  type OrchestrationInputTypeOption,
  type OrchestrationLintIssue,
  type OrchestrationLintSeverity,
  type OrchestrationOutputSpec,
  type OrchestrationPatchOptions,
  type OrchestrationStepNode,
  type OrchestrationStepType,
  type OrchestrationSystemValueSpec,
  type ParseOrchestrationOptions,
  type ServiceRequestWireSubType,
  type StepKindSpec,
  type StepTransformation,
  type UnverifiedWireSpellingSpec,
  type WirePatch,
  type WirePathSegment,
  type WireTreeDiffEntry,
  type WireTreeDiffKind,
} from '@tamesystems/jde-orchestrator'

/**
 * Unified wire-path editability gate: when `toolsVersion` is supplied, enforces the Tools-versioned
 * `DEFAULT_WIRE_EVIDENCE_REGISTRY` fail-closed (unknown/unsupported Tools versions or uncaptured
 * paths stay read-only); when omitted (legacy static schema queries), falls back to schema check.
 */
export function isWirePathEditable(
  componentId: StudioComponentId,
  path: string,
  toolsVersion?: string,
): boolean {
  if (toolsVersion !== undefined) {
    return isEvidenceWirePathEditable(componentId, path, toolsVersion).editable
  }
  return isStaticSchemaWirePathEditable(componentId, path)
}

/** Explicit non-shadowed alias for the unified boolean wire-path editability gate. */
export const isGraphWirePathEditable = isWirePathEditable
