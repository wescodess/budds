export const SIGN_IN_REDIRECT_QUERY = 'redirect'

const MAX_DESTINATION_LENGTH = 2048
const THREAD_VOID_PATH = /^\/app\/learn\/(?:void|thread)\/[^/]+\/?$/i
const LEARNING_VOID_PATH = /^\/app\/learn\/(?!(?:create|review|today|void|thread)(?:\/|$))[^/]+(?:\/calibration|\/sessions\/[^/]+)?\/?$/i
const PATH_CHARACTERS = /^[a-z0-9/._~-]+$/i
const DOT_SEGMENT = /(?:^|\/)\.{1,2}(?:\/|$)/
const ENCODED_SLASH = /%2f/i
const UNSAFE_RAW_CHARACTERS = /[^!-~]|\\/
const UNSAFE_DECODED_CHARACTERS = /[\\\p{Cc}]/u
const PERCENT_ESCAPE_RUN = /(?:%[a-f0-9]{2})+/gi

function isVoidPath(path: string) {
  return THREAD_VOID_PATH.test(path) || LEARNING_VOID_PATH.test(path)
}

function isSafeSuffix(suffix: string) {
  // URL query and fragment text can contain a literal percent. Decode the escapes
  // that are present, including nested ones, to rule out disguised controls.
  let value = decodeURIComponent(suffix)
  while (!UNSAFE_DECODED_CHARACTERS.test(value)) {
    const decoded = value.replace(PERCENT_ESCAPE_RUN, escape => decodeURIComponent(escape))
    if (decoded === value) return true
    value = decoded
  }
  return false
}

export function validateLearnSignInDestination(value: unknown, inheritedHash = ''): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_DESTINATION_LENGTH) return

  // An HTTP redirect to login can inherit the original fragment in the browser.
  const destination = !value.includes('#') && inheritedHash.startsWith('#') ? value + inheritedHash : value
  if (destination.length > MAX_DESTINATION_LENGTH || UNSAFE_RAW_CHARACTERS.test(destination)) return

  const suffixStart = destination.search(/[?#]/)
  const path = suffixStart === -1 ? destination : destination.slice(0, suffixStart)
  if (!isVoidPath(path) || ENCODED_SLASH.test(path)) return
  try {
    const decodedPath = decodeURIComponent(path)
    if (!isVoidPath(decodedPath) || !PATH_CHARACTERS.test(decodedPath) || DOT_SEGMENT.test(decodedPath)) return
    if (suffixStart !== -1 && !isSafeSuffix(destination.slice(suffixStart))) return
  } catch {
    return
  }

  return destination
}
