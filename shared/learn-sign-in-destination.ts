export const SIGN_IN_REDIRECT_QUERY = 'redirect'

const MAX_DESTINATION_LENGTH = 2048
const LEARN_PATH = /^\/app\/(?:folders\/[^/]+\/)?learn(?:\/|$)/i
const PATH_CHARACTERS = /^[a-z0-9/._~-]+$/i
const DOT_SEGMENT = /(?:^|\/)\.{1,2}(?:\/|$)/
const UNSAFE_RAW_CHARACTERS = /[^!-~]|\\/
const UNSAFE_DECODED_CHARACTERS = /[\\\p{Cc}]/u
const PERCENT_ESCAPE = /%[a-f0-9]{2}/i

export function validateLearnSignInDestination(value: unknown, inheritedHash = ''): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_DESTINATION_LENGTH) return

  // An HTTP redirect to login can inherit the original fragment in the browser.
  const destination = !value.includes('#') && inheritedHash.startsWith('#') ? value + inheritedHash : value
  if (destination.length > MAX_DESTINATION_LENGTH || UNSAFE_RAW_CHARACTERS.test(destination)) return

  const suffixStart = destination.search(/[?#]/)
  const path = suffixStart === -1 ? destination : destination.slice(0, suffixStart)
  if (!LEARN_PATH.test(path) || !PATH_CHARACTERS.test(path) || path.includes('//') || DOT_SEGMENT.test(path)) return

  // Query and fragment may contain URL-encoded data, but must parse without
  // controls, backslashes or a second layer of percent escapes.
  if (suffixStart !== -1) {
    try {
      const decodedSuffix = decodeURIComponent(destination.slice(suffixStart))
      if (UNSAFE_DECODED_CHARACTERS.test(decodedSuffix) || PERCENT_ESCAPE.test(decodedSuffix)) return
    } catch {
      return
    }
  }

  return destination
}
