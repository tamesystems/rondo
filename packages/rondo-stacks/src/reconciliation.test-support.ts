import {
  buildOfflineExecutionEnvelope,
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'

export function testSessionEnvelope(specId: string): SessionExecutionEnvelope {
  return {
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
    specId,
    specVersion: '1',
    userId: 'OP1',
    environment: 'JDV920',
    branchPlant: '*NONE',
    targetIdentity: 'test-station',
  }
}

export function testOfflineEnvelope(specId: string, bindingKey: string, name: string) {
  return buildOfflineExecutionEnvelope({
    envelope: testSessionEnvelope(specId),
    bindingKey,
    binding: { name, label: name, mode: 'mutation', inputFormat: 'inputs', offlineQueueable: true },
  })
}
