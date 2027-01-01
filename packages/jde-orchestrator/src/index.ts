// Root entrypoint for @tamesystems/jde-orchestrator (Gate 1).
// 100% offline, ES2022-only, zero runtime dependencies.

/** @public */
export { evaluateCallerImpact, validateCallerContracts } from './caller-contracts.ts'
/** @public */
export type * from './caller-contracts.ts'
/** @public */
export { parseCallerRegistry, resolveCallerMappings } from './caller-registry.ts'
/** @public */
export type * from './caller-registry.ts'
/** @public */
export {
  applyComponentPatches,
  diffComponentDocuments,
  diffComponentToPatches,
  viewComponentDocument,
  countLogicExtensionStatements,
  parseComponentDocument,
  parseStudioComponentMetadata,
  serializeComponentDocument,
  serializeStudioComponentMetadata,
} from './component-codecs.ts'
/** @public */
export type {
  AttachmentRequestDoc,
  ComponentCodecDocument,
  ConnectionDoc,
  ConnectorDoc,
  CrossReferenceDoc,
  CrossReferenceMapping,
  CustomRequestDoc,
  DataRequestDoc,
  DataRequestFilter,
  DataRequestReturnField,
  FormRequestAction,
  FormRequestDoc,
  FormRequestStepModel,
  JetDevelopmentDoc,
  LogicExtensionDoc,
  LogicExtensionFieldMap,
  LogicExtensionParam,
  LogicExtensionStatement,
  LogicExtensionTableOp,
  NotificationDoc,
  OrchestrationComponentDoc,
  ReportRequestDoc,
  RuleConditionSpec,
  RuleDoc,
  ScheduleDoc,
  WatchlistRequestDoc,
  WhiteListDoc,
  WidgetDoc,
  WorkflowDoc,
} from './component-codecs.ts'
/** @public */
export { buildSampleContractPayload, validateAndSimulateContract } from './contract-sim.ts'
/** @public */
export type {
  ContractDryRunResult,
  ContractValidationIssue,
  DryRunTraceStep,
} from './contract-sim.ts'
/** @public */
export { compareEnvironmentClosure, compareUdoSnapshotPair } from './env-compare.ts'
/** @public */
export type {
  CompareEnvironmentClosureOptions,
  EnvClosureDiffEntry,
  EnvCompareSource,
  EnvComparisonReport,
  EnvDependencyRead,
  EnvDependencyNode,
  EnvDriftHazard,
  EnvSupplementalDependency,
  EnvUdoDiffStatus,
  EnvUnresolvedCause,
  EnvUnresolvedEvidence,
  OmwPromotionManifest,
  OmwPromotionObject,
  UdoSnapshotRecord,
} from './env-compare.ts'
/** @public */
export {
  buildFlowStepTimingsMap,
  captureGoldenTrace,
  isRecordedGoldenTrace,
  parseGoldenTraceJson,
  sanitizeTracePayload,
  serializeGoldenTraceJson,
} from './golden-trace.ts'
/** @public */
export type {
  CaptureGoldenTraceOptions,
  FlowStepTiming,
  GoldenExecutionTrace,
  GoldenTraceProvenance,
  GoldenTraceStepSpan,
  ParseGoldenTraceResult,
} from './golden-trace.ts'
/** @public */
export {
  computeSourceFingerprint,
  diffOrchestrationDocuments,
  diffOrchestrationToPatches,
  extractEffectiveOrchestrationOutputs,
  fromNativeStepDiscriminator,
  getStepKindSpec,
  isValidNativeWireStepType,
  lintOrchestrationDocument,
  ORCHESTRATION_INPUT_TYPES,
  ORCHESTRATION_SYSTEM_VALUES,
  parseOrchestrationMetadata,
  serializeOrchestrationMetadata,
  STEP_KIND_TABLE,
  toNativeStepDiscriminator,
  walkOrchestrationSteps,
} from './graph-ir.ts'
/** @public */
export type {
  NativeStepDiscriminator,
  NativeWireStepType,
  OrchestrationDataType,
  OrchestrationDiffEntry,
  OrchestrationDiffKind,
  OrchestrationDocument,
  OrchestrationInputSpec,
  OrchestrationInputTypeOption,
  OrchestrationLintIssue,
  OrchestrationLintSeverity,
  OrchestrationOutputSpec,
  OrchestrationPatchOptions,
  OrchestrationStepNode,
  OrchestrationStepType,
  OrchestrationSystemValueSpec,
  ParseOrchestrationOptions,
  ServiceRequestWireSubType,
  StepKindSpec,
  StepTransformation,
} from './graph-ir.ts'
/** @public */
export {
  findComponentDescriptor,
  formatLifecycleLabel,
  matchComponentByUdo,
  normalizeLifecycleState,
  STUDIO_COMPONENTS,
} from './udo-catalog.ts'
/** @public */
export type {
  StudioReadCoverage,
  StudioReadCoverageResult,
  StudioReadCoverageStatus,
  StudioReadProvenance,
  OpenApiOperationSummary,
  StudioComponentDescriptor,
  StudioComponentId,
  StudioUdoSubtype,
  StudioUdoType,
  StudioVersionInfo,
  UdoActionSecurity,
  UdoCatalogItem,
  UdoDependencyRef,
  UdoLifecycleState,
} from './udo-catalog.ts'

/** @public */
export {
  applyWirePatch,
  applyWirePatches,
  readWirePath,
  formatWirePath,
  diffWireTrees,
  parseOpenDomain,
  openDomainToString,
  MASKED_SERVER_SECRET_LABEL,
  isMaskedServerSecret,
} from './wire-patch.ts'
/** @public */
export type {
  WirePathSegment,
  WirePatch,
  OpenDomainValue,
  WireTreeDiffKind,
  WireTreeDiffEntry,
} from './wire-patch.ts'
/** @public */
export {
  getFamilySchema,
  STUDIO_FAMILY_SCHEMAS,
  UNVERIFIED_WIRE_SPELLINGS,
  schemaFieldPath,
  readSchemaField,
  buildFieldPatches,
  buildHeaderPatches,
  isWirePathKnown,
  isWirePathEditable,
  isWirePathVerified,
  extractKeptAsSavedEntries,
} from './family-schema.ts'
/** @public */
export type {
  FieldValueCodec,
  FieldEffectAnnotation,
  FamilyFieldEditorHint,
  FamilyFieldSpec,
  FamilySchema,
  UnverifiedWireSpellingSpec,
  KeptAsSavedEntry,
} from './family-schema.ts'
