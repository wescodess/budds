const COURSE_UNAVAILABLE = new Set(['Course not found', 'Course deletion ownership mismatch'])

export const VOID_NOT_FOUND_MESSAGE = 'Void not found'

function serverMessage(message: string) {
  return message
    .replace(/^\[CONVEX [^\]]+\]\s*/, '')
    .replace(/^\[Request ID: [^\]]+\]\s*/, '')
    .replace(/^Server Error\s*/, '')
    .replace(/^(?:Uncaught )?(?:ConvexError|Error):\s*/, '')
    .split('\n', 1)[0]!
    .trim()
}

export function voidFailureMessage(message: string, fallback: string): string {
  if (COURSE_UNAVAILABLE.has(serverMessage(message))) return VOID_NOT_FOUND_MESSAGE
  return message || fallback
}
