/**
 * Pure closed-legacy guard matching `resolveLearnTeachingDispatch` for
 * `registration: { kind: 'legacy' }` on existing stored targets:
 * legacy registrations never accept any stamped or malformed `teachingExecutionRef`.
 */
export function isLegacyTeachingAllowed(
  rawRefs: readonly unknown[],
  _options?: { readonly surface?: 'canvas' | 'other' },
): boolean {
  return rawRefs.every(raw => raw === undefined)
}
