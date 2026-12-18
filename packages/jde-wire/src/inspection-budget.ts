// Reserve work before examining children so pending siblings share the same allowance.
export interface InspectionBudget {
  remaining: number
}

export function reserve(budget: InspectionBudget, count: number): boolean {
  budget.remaining -= count
  return budget.remaining >= 0
}

export function* ownEnumerableKeys(record: Record<string, unknown>): Generator<string> {
  for (const key in record) {
    if (Object.hasOwn(record, key)) {
      yield key
    }
  }
}
