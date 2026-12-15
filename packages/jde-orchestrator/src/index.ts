// Root entrypoint for @tamesystems/jde-orchestrator (Gate 1).
// 100% offline, ES2022-only, zero runtime dependencies.

export {
  countLogicExtensionStatements,
  parseComponentDocument,
  parseStudioComponentMetadata,
  serializeComponentDocument,
  serializeStudioComponentMetadata,
} from './component-codecs.ts'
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
export { buildSampleContractPayload, validateAndSimulateContract } from './contract-sim.ts'
export type {
  ContractDryRunResult,
  ContractValidationIssue,
  DryRunTraceStep,
} from './contract-sim.ts'
export { compareEnvironmentClosure, compareUdoSnapshotPair } from './env-compare.ts'
export type {
  CompareEnvironmentClosureOptions,
  EnvClosureDiffEntry,
  EnvCompareSource,
  EnvComparisonReport,
  EnvDriftHazard,
  EnvUdoDiffStatus,
  OmwPromotionManifest,
  OmwPromotionObject,
  UdoSnapshotRecord,
} from './env-compare.ts'
export {
  buildFlowStepTimingsMap,
  captureGoldenTrace,
  isRecordedGoldenTrace,
  parseGoldenTraceJson,
  sanitizeTracePayload,
  serializeGoldenTraceJson,
} from './golden-trace.ts'
export type {
  CaptureGoldenTraceOptions,
  FlowStepTiming,
  GoldenExecutionTrace,
  GoldenTraceProvenance,
  GoldenTraceStepSpan,
  ParseGoldenTraceResult,
} from './golden-trace.ts'
export {
  computeSourceFingerprint,
  diffOrchestrationDocuments,
  extractEffectiveOrchestrationOutputs,
  fromNativeStepDiscriminator,
  getStepKindSpec,
  isValidNativeWireStepType,
  lintOrchestrationDocument,
  parseOrchestrationMetadata,
  serializeOrchestrationMetadata,
  STEP_KIND_TABLE,
  toNativeStepDiscriminator,
  walkOrchestrationSteps,
} from './graph-ir.ts'
export type {
  NativeStepDiscriminator,
  NativeWireStepType,
  OrchestrationDataType,
  OrchestrationDiffEntry,
  OrchestrationDiffKind,
  OrchestrationDocument,
  OrchestrationInputSpec,
  OrchestrationLintIssue,
  OrchestrationLintSeverity,
  OrchestrationOutputSpec,
  OrchestrationStepNode,
  OrchestrationStepType,
  ParseOrchestrationOptions,
  ServiceRequestWireSubType,
  StepKindSpec,
  StepTransformation,
} from './graph-ir.ts'
export {
  findComponentDescriptor,
  formatLifecycleLabel,
  matchComponentByUdo,
  normalizeLifecycleState,
  STUDIO_COMPONENTS,
} from './udo-catalog.ts'
export type {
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
