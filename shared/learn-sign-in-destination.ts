export const SIGN_IN_REDIRECT_QUERY = 'redirect'

const MAX_DESTINATION_LENGTH = 2048
const THREAD_VOID_PATH = /^\/app\/learn\/(?:void|thread)\/[^/]+\/?$/i
const LEARNING_VOID_PATH = /^\/app\/learn\/(?!(?:create|review|today|void|thread)(?:\/|$))[^/]+(?:\/calibration|\/sessions\/[^/]+)?\/?$/i
const PATH_CHARACTERS = /^[a-z0-9/._~-]+$/i
const DOT_SEGMENT = /(?:^|\/)\.{1,2}(?:\/|$)/
const ENCODED_SLASH = /%2f/i
const UNSAFE_RAW_CHARACTERS = /[^!-~]|\\/
const UNSAFE_DECODED_CHARACTERS = /[\\\p{Cc}]/u
const ESCAPED_LITERAL_ASCII_CONTROL = /%25(?=0[a-f0-9]|1[a-f0-9]|7f)/gi
const PERCENT_ESCAPE_RUN = /(?:%[a-f0-9]{2})+/gi

function isVoidPath(path: string) {
  return THREAD_VOID_PATH.test(path) || LEARNING_VOID_PATH.test(path)
}

function isSafeSuffix(suffix: string) {
  // An explicitly escaped percent before a bare ASCII control escape is literal text.
  // Inspect the other nested escapes for disguised controls and backslashes.
  let value = decodeURIComponent(suffix.replace(ESCAPED_LITERAL_ASCII_CONTROL, '~'))
  while (!UNSAFE_DECODED_CHARACTERS.test(value)) {
    // Forgiving decoding keeps a malformed UTF-8 escape from hiding adjacent controls.
    const decoded = value.replace(PERCENT_ESCAPE_RUN, escape => new URLSearchParams(`value=${escape}`).get('value')!)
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

const MCP_OAUTH_AUTHORIZE_PATH = '/api/mcp/oauth/authorize'
const MCP_OAUTH_AUTHORIZE_ALLOWED_KEYS = new Set([
  'client_id',
  'redirect_uri',
  'response_type',
  'scope',
  'code_challenge',
  'code_challenge_method',
  'state',
  'resource',
])
const MCP_OAUTH_AUTHORIZE_REQUIRED_KEYS = [
  'client_id',
  'redirect_uri',
  'response_type',
  'scope',
  'code_challenge',
  'code_challenge_method',
  'state',
] as const

export function validateMcpOAuthAuthorizeSignInDestination(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_DESTINATION_LENGTH) return
  if (value.includes('#') || UNSAFE_RAW_CHARACTERS.test(value)) return

  const queryStart = value.indexOf('?')
  if (queryStart === -1) return

  const path = value.slice(0, queryStart)
  if (path !== MCP_OAUTH_AUTHORIZE_PATH || ENCODED_SLASH.test(path)) return

  const suffix = value.slice(queryStart)
  try {
    if (!isSafeSuffix(suffix)) return
  } catch {
    return
  }

  const params = new URLSearchParams(suffix.slice(1))
  const seenKeys = new Set<string>()
  for (const [key, paramValue] of params.entries()) {
    if (!MCP_OAUTH_AUTHORIZE_ALLOWED_KEYS.has(key) || seenKeys.has(key) || paramValue.length === 0) {
      return
    }
    seenKeys.add(key)
  }

  for (const requiredKey of MCP_OAUTH_AUTHORIZE_REQUIRED_KEYS) {
    if (!seenKeys.has(requiredKey)) return
  }

  if (params.get('response_type') !== 'code' || params.get('code_challenge_method') !== 'S256') {
    return
  }

  return value
}

const STARTER_TRACK_CREATE_PATH = '/app/learn/create'
const STARTER_TRACK_SLUG_MIN_LENGTH = 2
const STARTER_TRACK_SLUG_MAX_LENGTH = 64
export const STARTER_TRACK_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

export function isValidStarterTrackSlug(value: unknown): value is string {
  return (
    typeof value === 'string'
    && value.length >= STARTER_TRACK_SLUG_MIN_LENGTH
    && value.length <= STARTER_TRACK_SLUG_MAX_LENGTH
    && STARTER_TRACK_SLUG_RE.test(value)
  )
}

export function buildStarterTrackCreatePath(slug: string): string | undefined {
  if (!isValidStarterTrackSlug(slug)) return undefined
  return `${STARTER_TRACK_CREATE_PATH}?track=${slug}`
}

/**
 * Validates first-party starter-track enrollment sign-in redirects strictly
 * matching `/app/learn/create?track=<slug>` where `<slug>` satisfies the
 * authoritative slug format (`^[a-z0-9]+(?:-[a-z0-9]+)*$`, 2..64 chars).
 * Rejects extra parameters, fragments, encoded control characters, traversal,
 * and open redirects.
 */
export function validateLearnStarterTrackSignInDestination(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_DESTINATION_LENGTH) return
  if (value.includes('#') || UNSAFE_RAW_CHARACTERS.test(value)) return

  const queryStart = value.indexOf('?')
  if (queryStart === -1) return

  const path = value.slice(0, queryStart)
  if (path !== STARTER_TRACK_CREATE_PATH || ENCODED_SLASH.test(path)) return

  const suffix = value.slice(queryStart)
  try {
    if (!isSafeSuffix(suffix)) return
  } catch {
    return
  }

  const rawQuery = suffix.slice(1)
  if (!rawQuery.startsWith('track=') || rawQuery.includes('&')) return

  const params = new URLSearchParams(rawQuery)
  const keys = [...params.keys()]
  if (keys.length !== 1 || keys[0] !== 'track') return

  const slug = params.get('track')
  if (!isValidStarterTrackSlug(slug)) return

  // Canonicalize strictly to `/app/learn/create?track=<slug>` so raw percent-encoded
  // equivalents cannot smuggle alternate query encodings.
  if (value !== `${STARTER_TRACK_CREATE_PATH}?track=${slug}`) return

  return value
}
