/**
 * Module-load-pure companion to `APPROVED_LEARN_TEACHING_EPOCHS.length > 0`.
 * Legacy modules may inspect this flag without importing the runtime epoch
 * registry (preserving module evaluation order and zero-overhead off parity).
 * Locked by tests to equal `APPROVED_LEARN_TEACHING_EPOCHS.length > 0`.
 */
export const HAS_APPROVED_LEARN_TEACHING_EPOCHS = false
