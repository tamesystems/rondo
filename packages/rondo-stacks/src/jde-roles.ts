import { toInputs, type EnterpriseOne } from '@tamesystems/rondo-host'

import { detectReplyShape } from './reply-inspect.ts'
import type { StackSpec } from './spec.ts'
import { toReadOnlyClient } from './transport-ports.ts'
import { compileStackIR } from './stack-ir.ts'

// Hydrates a signed-in user's effective JD Edwards roles from F95921 (Role Relationships)
// via a lightweight read-only orchestration, falling back gracefully to `top.getUserInfo().role` / `top.getLoginRole()`.
// Note: client-side `hasRole` is UI ergonomics only; real JDE security is enforced server-side
// by Orchestration View/Action Security (P00950 / F00950) and UDO security on every call.

export const DEFAULT_USER_ROLES_ORCHESTRATION = 'E1STACKS_ORCH_USERROLES'

export interface LoadedJdeRoles {
  readonly roles: readonly string[]
  readonly source: 'f95921' | 'host' | 'none'
}

const ROLE_KEY_CANDIDATES: readonly string[] = [
  'F95921_FRROLE',
  'FRROLE',
  'F95921_RLTOROLE',
  'RLTOROLE',
  'TOROLE',
  'F95921_TOROLE',
  'role',
  'Role',
  'ROLE',
]

function normalizeRole(raw: unknown): string | undefined {
  if (typeof raw !== 'string') {
    return undefined
  }
  const clean = raw.trim().toUpperCase()
  return clean === '' ? undefined : clean
}

function readRoleFromRow(row: Readonly<Record<string, unknown>>): string | undefined {
  for (const key of ROLE_KEY_CANDIDATES) {
    if (Object.hasOwn(row, key)) {
      const role = normalizeRole(row[key])
      if (role !== undefined) {
        return role
      }
    }
  }
  for (const [key, val] of Object.entries(row)) {
    if (/TOROLE|ROLE$/i.test(key)) {
      const role = normalizeRole(val)
      if (role !== undefined) {
        return role
      }
    }
  }
  return undefined
}

function collectFromArray(items: readonly unknown[], add: (candidate: unknown) => void): void {
  for (const item of items) {
    if (typeof item === 'string') {
      add(item)
    } else if (typeof item === 'object' && item !== null) {
      add(readRoleFromRow(item as Record<string, unknown>))
    }
  }
}

/** Extracts normalized, deduplicated JD Edwards role names from an `F95921` AIS reply. */
export function extractRolesFromF95921Reply(reply: unknown): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (candidate: unknown) => {
    const role = normalizeRole(candidate)
    if (role !== undefined && !seen.has(role)) {
      seen.add(role)
      out.push(role)
    }
  }
  if (Array.isArray(reply)) {
    collectFromArray(reply, add)
    return out
  }
  if (typeof reply === 'object' && reply !== null) {
    const directRoles = (reply as Record<string, unknown>).roles
    if (Array.isArray(directRoles)) {
      collectFromArray(directRoles, add)
      if (out.length > 0) {
        return out
      }
    }
  }
  const shape = detectReplyShape(reply)
  for (const row of shape.sampleRows ?? []) {
    add(readRoleFromRow(row))
  }
  return out
}

/** Loads effective JD Edwards `F95921` roles for the signed-in user, falling back safely to the host sign-in role. */
export async function loadJdeUserRoles(
  enterpriseOne: EnterpriseOne,
  options?: { readonly orchestrationName?: string | undefined },
): Promise<LoadedJdeRoles> {
  if (enterpriseOne.user.roles && enterpriseOne.user.roles.length > 0) {
    return { roles: enterpriseOne.user.roles, source: 'f95921' }
  }
  const orchName = options?.orchestrationName?.trim() || DEFAULT_USER_ROLES_ORCHESTRATION
  try {
    const readClient = toReadOnlyClient(enterpriseOne.client)
    const reply = await readClient.invokeReadOrchestration(
      orchName,
      toInputs({ USER: enterpriseOne.user.userId }),
    )
    const parsed = extractRolesFromF95921Reply(reply)
    if (parsed.length > 0) {
      return { roles: parsed, source: 'f95921' }
    }
  } catch {
    // Environments without E1STACKS_ORCH_USERROLES gracefully fall back to the host sign-in role.
  }
  const hostRole = normalizeRole(enterpriseOne.user.role)
  if (hostRole !== undefined) {
    return { roles: [hostRole], source: 'host' }
  }
  return { roles: [], source: 'none' }
}

/** Collects every JD Edwards role name referenced by `hasRole` rules anywhere in a StackSpec. */
export function collectSpecReferencedRoles(spec: StackSpec): string[] {
  return [...compileStackIR(spec).referencedRoles]
}
