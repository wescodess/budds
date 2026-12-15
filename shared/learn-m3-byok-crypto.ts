/**
 * Pure Web Crypto AES-256-GCM BYOK credential envelope, multi-version keyring,
 * masked credential projection, secret canary scrubbing, and OpenRouter PKCE
 * S256 helpers for Milestone M3.
 *
 * Security invariants (Astra Pre-Build Blueprint #1 — Section 2):
 * - Dedicated 256-bit (exact 32-byte) server-only master key material with
 *   positive integer key versions for zero-downtime key rotation.
 * - Fresh 96-bit (12-byte) random nonce via `crypto.getRandomValues` per write
 *   and 128-bit AES-GCM authentication tag.
 * - Deterministic length-prefixed canonical UTF-8 AAD binding all 6 immutable
 *   attributes: `(purpose, envelopeVersion, canonicalOwner, provider, keyId, keyVersion)`.
 * - Fail-closed decryption: zero plaintext or legacy Base64 compatibility fallback.
 * - Zero Node-only imports so the module runs identically in Node/Nitro and
 *   Convex edge runtimes.
 */

export const BYOK_PROVIDERS = Object.freeze([
  'openrouter',
  'openai',
  'anthropic',
  'gemini',
] as const)

export type ByokProvider = typeof BYOK_PROVIDERS[number]

export const BYOK_PROVIDER_LABELS: Readonly<Record<ByokProvider, string>> = Object.freeze({
  openrouter: 'OpenRouter',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
})

export const BYOK_CREDENTIAL_ENVELOPE_PURPOSE = 'budds.m3.byok_credential.v1' as const
export const BYOK_OPENROUTER_PKCE_VERIFIER_PURPOSE = 'budds.m3.openrouter_pkce_verifier.v1' as const

export const BYOK_ENVELOPE_PURPOSES = Object.freeze([
  BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
  BYOK_OPENROUTER_PKCE_VERIFIER_PURPOSE,
] as const)

export type ByokEnvelopePurpose = typeof BYOK_ENVELOPE_PURPOSES[number]

export const BYOK_CREDENTIAL_STATUSES = Object.freeze([
  'active',
  'rotating',
  'revoked',
] as const)

export type ByokCredentialStatus = typeof BYOK_CREDENTIAL_STATUSES[number]

export const BYOK_CONNECTION_SOURCES = Object.freeze([
  'openrouter_pkce',
  'direct_api_key',
] as const)

export type ByokConnectionSource = typeof BYOK_CONNECTION_SOURCES[number]

export const BYOK_ENVELOPE_VERSION = 1 as const
export const BYOK_KEY_BYTE_LENGTH = 32 as const
export const BYOK_NONCE_BYTE_LENGTH = 12 as const
export const BYOK_AUTH_TAG_BITS = 128 as const
export const BYOK_AUTH_TAG_BYTE_LENGTH = 16 as const
export const BYOK_MAX_PLAINTEXT_BYTES = 16_384 as const

const AAD_DOMAIN_TAG = 'budds-m3-byok-aad-v1'
const ENVELOPE_STRING_PREFIX = 'byok1'
const PKCE_VERIFIER_BYTE_LENGTH = 32
const PKCE_STATE_BYTE_LENGTH = 32
const PKCE_VERIFIER_REGEX = /^[A-Za-z0-9._~-]{43,128}$/
const POSITIVE_INT_STRING_REGEX = /^[1-9]\d*$/
const HEX_64_REGEX = /^[0-9a-fA-F]{64}$/
const LOWER_HEX_64_REGEX = /^[0-9a-f]{64}$/
const BASE64_STD_44_REGEX = /^[A-Za-z0-9+/]{43}=$/
const BASE64_STD_43_REGEX = /^[A-Za-z0-9+/]{43}$/
const BASE64URL_43_REGEX = /^[A-Za-z0-9_-]{43}$/
const BASE64URL_STRICT_REGEX = /^[A-Za-z0-9_-]+$/
const MASKED_SUFFIX_REGEX = /^\*{4}[!-~]{0,4}$/
const BYOK_NONCE_BASE64URL_LENGTH = 16
const BYOK_MIN_CIPHERTEXT_BASE64URL_LENGTH = 23
const BYOK_MAX_CIPHERTEXT_BASE64URL_LENGTH = 21_867

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function hasWhitespaceOrControlChar(value: string): boolean {
  if (hasControlChar(value)) return true
  return /\s/.test(value)
}

const providerSet = new Set<string>(BYOK_PROVIDERS)
const purposeSet = new Set<string>(BYOK_ENVELOPE_PURPOSES)
const statusSet = new Set<string>(BYOK_CREDENTIAL_STATUSES)
const connectionSourceSet = new Set<string>(BYOK_CONNECTION_SOURCES)

const utf8Encoder = new TextEncoder()
const utf8DecoderStrict = new TextDecoder('utf-8', { fatal: true })

export type ByokCryptoErrorCode =
  | 'INVALID_KEY_MATERIAL'
  | 'UNKNOWN_KEY_VERSION'
  | 'INVALID_ENVELOPE'
  | 'UNSUPPORTED_ENVELOPE_VERSION'
  | 'INVALID_AAD'
  | 'DECRYPTION_FAILED'
  | 'INVALID_PLAINTEXT'
  | 'INVALID_PKCE_INPUT'
  | 'INVALID_PROJECTION_INPUT'

export class ByokCryptoError extends Error {
  readonly code: ByokCryptoErrorCode

  constructor(code: ByokCryptoErrorCode, message: string) {
    super(message)
    this.name = 'ByokCryptoError'
    this.code = code
  }
}

export interface ByokMasterKeyring {
  readonly currentKeyVersion: number
  readonly keysByVersion: Readonly<Record<number, Uint8Array<ArrayBuffer>>>
}

export interface ByokEnvelopeAadInput {
  readonly purpose: ByokEnvelopePurpose
  readonly envelopeVersion?: number
  readonly canonicalOwner: string
  readonly provider: ByokProvider
  readonly keyId: string
  readonly keyVersion: number
}

export interface ByokEnvelopeContext {
  readonly purpose: ByokEnvelopePurpose
  readonly canonicalOwner: string
  readonly provider: ByokProvider
  readonly keyId: string
}

export interface ByokEncryptedEnvelope {
  readonly envelopeVersion: typeof BYOK_ENVELOPE_VERSION
  readonly purpose: ByokEnvelopePurpose
  readonly keyVersion: number
  readonly nonce: string
  readonly ciphertext: string
  readonly aadDigest: string
}

export interface SafeByokCredentialProjectionInput {
  readonly keyId: string
  readonly provider: ByokProvider
  readonly keyVersion: number
  readonly credentialGeneration: number
  readonly status: ByokCredentialStatus
  readonly connectionSource?: ByokConnectionSource
  readonly maskedSuffix?: string
  readonly rawSecret?: string
  readonly createdAt?: number
  readonly updatedAt?: number
  readonly revokedAt?: number
}

export interface SafeByokCredentialSummary {
  readonly keyId: string
  readonly provider: ByokProvider
  readonly providerLabel: string
  readonly maskedSuffix: string
  readonly keyVersion: number
  readonly credentialGeneration: number
  readonly status: ByokCredentialStatus
  readonly connectionSource?: ByokConnectionSource
  readonly createdAt?: number
  readonly updatedAt?: number
  readonly revokedAt?: number
}

export interface OpenRouterPkcePair {
  readonly codeVerifier: string
  readonly codeChallenge: string
  readonly codeChallengeMethod: 'S256'
  readonly state: string
  readonly stateDigest: string
}

export function isByokProvider(value: unknown): value is ByokProvider {
  return typeof value === 'string' && providerSet.has(value)
}

export function isByokEnvelopePurpose(value: unknown): value is ByokEnvelopePurpose {
  return typeof value === 'string' && purposeSet.has(value)
}

export function isByokCredentialStatus(value: unknown): value is ByokCredentialStatus {
  return typeof value === 'string' && statusSet.has(value)
}

export function isByokConnectionSource(value: unknown): value is ByokConnectionSource {
  return typeof value === 'string' && connectionSourceSet.has(value)
}

function copyBytesToArrayBuffer(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  copy.set(bytes)
  return copy
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(hex.length / 2))
  for (let i = 0; i < bytes.byteLength; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary)
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function decodeStrictBase64ToBytes(encoded: string): Uint8Array<ArrayBuffer> | null {
  let binary: string
  try {
    binary = atob(encoded)
  }
  catch {
    return null
  }
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function decodeStrictBase64Url(encoded: string): Uint8Array<ArrayBuffer> | null {
  if (encoded.length === 0 || encoded.length % 4 === 1 || !BASE64URL_STRICT_REGEX.test(encoded)) {
    return null
  }
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/')
    + '='.repeat((4 - (encoded.length % 4)) % 4)
  const decoded = decodeStrictBase64ToBytes(padded)
  if (!decoded) return null
  // Canonical re-encode check prevents malleable unused trailing bits.
  if (bytesToBase64Url(decoded) !== encoded) return null
  return decoded
}

function isAllZeroBytes(bytes: Uint8Array): boolean {
  let acc = 0
  for (let i = 0; i < bytes.byteLength; i++) {
    acc |= bytes[i]!
  }
  return acc === 0
}

export function assertValidByokKeyVersion(version: unknown): number {
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    throw new ByokCryptoError('UNKNOWN_KEY_VERSION', 'BYOK key version must be a positive safe integer >= 1')
  }
  return version
}

export function formatByokKeyVersion(version: number): string {
  const validated = assertValidByokKeyVersion(version)
  return `v${validated}`
}

export function parseByokKeyVersion(value: number | string): number {
  if (typeof value === 'number') {
    return assertValidByokKeyVersion(value)
  }
  if (typeof value !== 'string') {
    throw new ByokCryptoError('UNKNOWN_KEY_VERSION', 'BYOK key version must be a positive integer or canonical vN string')
  }
  const normalized = value.startsWith('v') ? value.slice(1) : value
  if (!POSITIVE_INT_STRING_REGEX.test(normalized)) {
    throw new ByokCryptoError('UNKNOWN_KEY_VERSION', 'BYOK key version string is malformed')
  }
  return assertValidByokKeyVersion(Number(normalized))
}

/**
 * Decodes dedicated server-only BYOK key material (exact 32 bytes / 256 bits)
 * from raw `Uint8Array`, 64-char hex, padded Base64, or unpadded Base64url.
 * Rejects missing, truncated, oversized, malformed, or all-zero keys.
 */
export function decodeByokKeyMaterial(raw: string | Uint8Array): Uint8Array<ArrayBuffer> {
  if (raw instanceof Uint8Array) {
    if (raw.byteLength !== BYOK_KEY_BYTE_LENGTH) {
      throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'BYOK master key must be exactly 32 bytes')
    }
    if (isAllZeroBytes(raw)) {
      throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'BYOK master key must not be all-zero bytes')
    }
    return copyBytesToArrayBuffer(raw)
  }

  if (typeof raw !== 'string') {
    throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'BYOK master key must be a 32-byte string or Uint8Array')
  }

  const trimmed = raw.trim()
  if (!trimmed || trimmed !== raw) {
    throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'BYOK master key must be non-empty without surrounding whitespace')
  }

  let decoded: Uint8Array<ArrayBuffer> | null = null
  if (HEX_64_REGEX.test(trimmed)) {
    decoded = hexToBytes(trimmed)
  }
  else if (BASE64_STD_44_REGEX.test(trimmed)) {
    const candidate = decodeStrictBase64ToBytes(trimmed)
    if (candidate && bytesToBase64(candidate) === trimmed) {
      decoded = candidate
    }
  }
  else if (BASE64_STD_43_REGEX.test(trimmed)) {
    const candidate = decodeStrictBase64ToBytes(`${trimmed}=`)
    if (candidate && bytesToBase64(candidate) === `${trimmed}=`) {
      decoded = candidate
    }
  }
  else if (BASE64URL_43_REGEX.test(trimmed)) {
    decoded = decodeStrictBase64Url(trimmed)
  }

  if (!decoded || decoded.byteLength !== BYOK_KEY_BYTE_LENGTH) {
    throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'BYOK master key must decode strictly to exactly 32 bytes (hex or Base64/Base64url)')
  }
  if (isAllZeroBytes(decoded)) {
    throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'BYOK master key must not be all-zero bytes')
  }
  return decoded
}

/**
 * Builds an immutable, versioned BYOK master keyring for zero-downtime key rotation.
 * New writes use `currentKeyVersion`; older envelopes decrypt cleanly via their
 * recorded `keyVersion` until rotated.
 */
export function createByokKeyring(input: {
  readonly currentKeyVersion: number
  readonly keys: Readonly<Record<number | string, string | Uint8Array>>
}): ByokMasterKeyring {
  if (!input || typeof input !== 'object' || !input.keys || typeof input.keys !== 'object' || Array.isArray(input.keys)) {
    throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'BYOK keyring requires a valid keys map')
  }

  const currentKeyVersion = assertValidByokKeyVersion(input.currentKeyVersion)
  const keysByVersion = Object.create(null) as Record<number, Uint8Array<ArrayBuffer>>
  const rawEntries = Object.entries(input.keys)

  if (rawEntries.length === 0) {
    throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'BYOK keyring must contain at least one key version')
  }

  for (const [rawVersion, rawMaterial] of rawEntries) {
    if (!POSITIVE_INT_STRING_REGEX.test(rawVersion)) {
      throw new ByokCryptoError('UNKNOWN_KEY_VERSION', 'BYOK keyring version keys must be canonical positive integers')
    }
    const version = assertValidByokKeyVersion(Number(rawVersion))
    keysByVersion[version] = decodeByokKeyMaterial(rawMaterial)
  }

  if (!(currentKeyVersion in keysByVersion)) {
    throw new ByokCryptoError('UNKNOWN_KEY_VERSION', 'BYOK keyring currentKeyVersion is not present in keys map')
  }

  return Object.freeze({
    currentKeyVersion,
    keysByVersion: Object.freeze(keysByVersion),
  })
}

export interface ByokKeyringEnvInput {
  readonly BYOK_KEY_ENCRYPTION_KEY?: string
  readonly BYOK_KEY_ENCRYPTION_KEY_VERSION?: string | number
  readonly BYOK_KEY_ENCRYPTION_KEYS_JSON?: string
}

/**
 * Parses a versioned BYOK keyring from dedicated server-only environment variables:
 * - `BYOK_KEY_ENCRYPTION_KEY`: primary 32-byte key (hex or Base64/Base64url)
 * - `BYOK_KEY_ENCRYPTION_KEY_VERSION`: optional positive integer (defaults to `1`)
 * - `BYOK_KEY_ENCRYPTION_KEYS_JSON`: optional JSON map `{ "1": "...", "2": "..." }` for rotation
 */
export function parseByokKeyringFromEnv(env: ByokKeyringEnvInput): ByokMasterKeyring {
  if (!env || typeof env !== 'object') {
    throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'BYOK keyring environment input is missing')
  }

  const keys: Record<number, string> = {}

  if (env.BYOK_KEY_ENCRYPTION_KEYS_JSON !== undefined && env.BYOK_KEY_ENCRYPTION_KEYS_JSON !== '') {
    let parsed: unknown
    try {
      parsed = JSON.parse(env.BYOK_KEY_ENCRYPTION_KEYS_JSON)
    }
    catch {
      throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'BYOK_KEY_ENCRYPTION_KEYS_JSON must be valid JSON')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'BYOK_KEY_ENCRYPTION_KEYS_JSON must be a JSON object')
    }
    for (const [rawVersion, rawValue] of Object.entries(parsed as Record<string, unknown>)) {
      if (!POSITIVE_INT_STRING_REGEX.test(rawVersion) || typeof rawValue !== 'string') {
        throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'BYOK_KEY_ENCRYPTION_KEYS_JSON entries must map positive integer versions to key strings')
      }
      const version = assertValidByokKeyVersion(Number(rawVersion))
      keys[version] = rawValue
    }
  }

  const currentKeyVersion = env.BYOK_KEY_ENCRYPTION_KEY_VERSION !== undefined && env.BYOK_KEY_ENCRYPTION_KEY_VERSION !== ''
    ? parseByokKeyVersion(env.BYOK_KEY_ENCRYPTION_KEY_VERSION)
    : 1

  if (env.BYOK_KEY_ENCRYPTION_KEY !== undefined && env.BYOK_KEY_ENCRYPTION_KEY !== '') {
    if (currentKeyVersion in keys && keys[currentKeyVersion] !== env.BYOK_KEY_ENCRYPTION_KEY) {
      throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'Conflicting BYOK key material configured for currentKeyVersion')
    }
    keys[currentKeyVersion] = env.BYOK_KEY_ENCRYPTION_KEY
  }

  return createByokKeyring({ currentKeyVersion, keys })
}

function assertBoundedIdentifier(value: unknown, fieldName: string, maxLength: number): string {
  if (typeof value !== 'string') {
    throw new ByokCryptoError('INVALID_AAD', `BYOK AAD ${fieldName} must be a non-empty string`)
  }
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed !== value || trimmed.length > maxLength || hasControlChar(trimmed)) {
    throw new ByokCryptoError('INVALID_AAD', `BYOK AAD ${fieldName} is invalid`)
  }
  return trimmed
}

/**
 * Constructs deterministic length-prefixed canonical UTF-8 AAD binding all 6
 * immutable attributes:
 * `(purpose, envelopeVersion, canonicalOwner, provider, keyId, keyVersion)`.
 */
export function buildCanonicalByokAad(input: ByokEnvelopeAadInput): Uint8Array<ArrayBuffer> {
  if (!input || typeof input !== 'object') {
    throw new ByokCryptoError('INVALID_AAD', 'BYOK AAD input must be an object')
  }

  if (!isByokEnvelopePurpose(input.purpose)) {
    throw new ByokCryptoError('INVALID_AAD', 'BYOK AAD purpose is not in the closed purpose allowlist')
  }

  const envelopeVersion = input.envelopeVersion ?? BYOK_ENVELOPE_VERSION
  if (envelopeVersion !== BYOK_ENVELOPE_VERSION) {
    throw new ByokCryptoError('UNSUPPORTED_ENVELOPE_VERSION', 'Unsupported BYOK envelopeVersion')
  }

  const canonicalOwner = assertBoundedIdentifier(input.canonicalOwner, 'canonicalOwner', 256)
  if (!isByokProvider(input.provider)) {
    throw new ByokCryptoError('INVALID_AAD', 'BYOK AAD provider is not in the closed provider allowlist')
  }
  const keyId = assertBoundedIdentifier(input.keyId, 'keyId', 128)
  const keyVersion = assertValidByokKeyVersion(input.keyVersion)

  const domainBytes = utf8Encoder.encode(AAD_DOMAIN_TAG)
  const tupleFields = [
    utf8Encoder.encode(input.purpose),
    utf8Encoder.encode(String(envelopeVersion)),
    utf8Encoder.encode(canonicalOwner),
    utf8Encoder.encode(input.provider),
    utf8Encoder.encode(keyId),
    utf8Encoder.encode(String(keyVersion)),
  ]

  let totalBytes = domainBytes.byteLength + 4
  for (const field of tupleFields) {
    totalBytes += 4 + field.byteLength
  }

  const buffer = new ArrayBuffer(totalBytes)
  const output = new Uint8Array(buffer)
  const view = new DataView(buffer)

  output.set(domainBytes, 0)
  let offset = domainBytes.byteLength
  view.setUint32(offset, tupleFields.length, false)
  offset += 4

  for (const field of tupleFields) {
    view.setUint32(offset, field.byteLength, false)
    offset += 4
    output.set(field, offset)
    offset += field.byteLength
  }

  return output
}

export async function computeSha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === 'string'
    ? copyBytesToArrayBuffer(utf8Encoder.encode(input))
    : copyBytesToArrayBuffer(input)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return bytesToHex(new Uint8Array(digest))
}

export async function computeKeyedDigest(
  secretKey: string | Uint8Array,
  message: string | Uint8Array,
): Promise<string> {
  const keyBytes = typeof secretKey === 'string'
    ? copyBytesToArrayBuffer(utf8Encoder.encode(secretKey))
    : copyBytesToArrayBuffer(secretKey)
  if (keyBytes.byteLength === 0) {
    throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'Keyed digest secret key must be non-empty')
  }
  const messageBytes = typeof message === 'string'
    ? copyBytesToArrayBuffer(utf8Encoder.encode(message))
    : copyBytesToArrayBuffer(message)

  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', cryptoKey, messageBytes)
  return bytesToHex(new Uint8Array(signature))
}

export function timingSafeEqualHex(left: string, right: string): boolean {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length || left.length === 0) {
    return false
  }
  let diff = 0
  for (let i = 0; i < left.length; i++) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i)
  }
  return diff === 0
}

export async function computeByokAadDigest(input: ByokEnvelopeAadInput): Promise<string> {
  return await computeSha256Hex(buildCanonicalByokAad(input))
}

async function importAesGcmKey(
  keyring: ByokMasterKeyring,
  keyVersion: number,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  if (!keyring || typeof keyring !== 'object' || !keyring.keysByVersion || typeof keyring.keysByVersion !== 'object') {
    throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'BYOK keyring is invalid')
  }
  const validatedVersion = assertValidByokKeyVersion(keyVersion)
  const keyBytes = Object.prototype.hasOwnProperty.call(keyring.keysByVersion, validatedVersion)
    ? keyring.keysByVersion[validatedVersion]
    : undefined

  if (!keyBytes) {
    throw new ByokCryptoError('UNKNOWN_KEY_VERSION', `Unknown BYOK keyVersion: ${validatedVersion}`)
  }

  const normalizedKey = decodeByokKeyMaterial(keyBytes)
  return await crypto.subtle.importKey(
    'raw',
    normalizedKey,
    'AES-GCM',
    false,
    [usage],
  )
}

/**
 * Encrypts a BYOK secret (API key or OpenRouter PKCE verifier) using AES-256-GCM
 * with a fresh 96-bit random nonce, 128-bit auth tag, and canonical 6-attribute AAD.
 */
export async function encryptByokSecret(
  plaintext: string,
  context: ByokEnvelopeContext,
  keyring: ByokMasterKeyring,
): Promise<ByokEncryptedEnvelope> {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new ByokCryptoError('INVALID_PLAINTEXT', 'BYOK secret plaintext must be a non-empty string')
  }

  const plaintextBytes = copyBytesToArrayBuffer(utf8Encoder.encode(plaintext))
  if (plaintextBytes.byteLength > BYOK_MAX_PLAINTEXT_BYTES) {
    throw new ByokCryptoError('INVALID_PLAINTEXT', 'BYOK secret plaintext exceeds maximum allowed byte length')
  }

  if (!keyring || typeof keyring !== 'object') {
    throw new ByokCryptoError('INVALID_KEY_MATERIAL', 'BYOK keyring is required')
  }

  const keyVersion = assertValidByokKeyVersion(keyring.currentKeyVersion)
  const aadBytes = buildCanonicalByokAad({
    purpose: context.purpose,
    envelopeVersion: BYOK_ENVELOPE_VERSION,
    canonicalOwner: context.canonicalOwner,
    provider: context.provider,
    keyId: context.keyId,
    keyVersion,
  })
  const aadDigest = await computeSha256Hex(aadBytes)
  const key = await importAesGcmKey(keyring, keyVersion, 'encrypt')
  const nonce = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(BYOK_NONCE_BYTE_LENGTH)))

  const encrypted = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: nonce,
      additionalData: aadBytes,
      tagLength: BYOK_AUTH_TAG_BITS,
    },
    key,
    plaintextBytes,
  )

  return Object.freeze({
    envelopeVersion: BYOK_ENVELOPE_VERSION,
    purpose: context.purpose,
    keyVersion,
    nonce: bytesToBase64Url(nonce),
    ciphertext: bytesToBase64Url(new Uint8Array(encrypted)),
    aadDigest,
  })
}

function validateEnvelopeShape(envelope: unknown): ByokEncryptedEnvelope {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new ByokCryptoError('INVALID_ENVELOPE', 'BYOK envelope must be a structured envelope object')
  }

  const candidate = envelope as Record<string, unknown>
  if (candidate.envelopeVersion !== BYOK_ENVELOPE_VERSION) {
    throw new ByokCryptoError('UNSUPPORTED_ENVELOPE_VERSION', 'Unsupported BYOK envelopeVersion')
  }

  if (!isByokEnvelopePurpose(candidate.purpose)) {
    throw new ByokCryptoError('INVALID_ENVELOPE', 'BYOK envelope purpose is invalid')
  }

  const keyVersion = assertValidByokKeyVersion(candidate.keyVersion)

  if (
    typeof candidate.nonce !== 'string'
    || candidate.nonce.length !== BYOK_NONCE_BASE64URL_LENGTH
    || !BASE64URL_STRICT_REGEX.test(candidate.nonce)
  ) {
    throw new ByokCryptoError('INVALID_ENVELOPE', 'BYOK envelope nonce must be a 16-char Base64url string')
  }

  if (
    typeof candidate.ciphertext !== 'string'
    || candidate.ciphertext.length < BYOK_MIN_CIPHERTEXT_BASE64URL_LENGTH
    || candidate.ciphertext.length > BYOK_MAX_CIPHERTEXT_BASE64URL_LENGTH
    || candidate.ciphertext.length % 4 === 1
    || !BASE64URL_STRICT_REGEX.test(candidate.ciphertext)
  ) {
    throw new ByokCryptoError('INVALID_ENVELOPE', 'BYOK envelope ciphertext must be a bounded Base64url string')
  }

  if (typeof candidate.aadDigest !== 'string' || !LOWER_HEX_64_REGEX.test(candidate.aadDigest)) {
    throw new ByokCryptoError('INVALID_ENVELOPE', 'BYOK envelope aadDigest must be a 64-char lowercase hex digest')
  }

  return {
    envelopeVersion: BYOK_ENVELOPE_VERSION,
    purpose: candidate.purpose,
    keyVersion,
    nonce: candidate.nonce,
    ciphertext: candidate.ciphertext,
    aadDigest: candidate.aadDigest,
  }
}

/**
 * Strictly decrypts a BYOK AES-256-GCM envelope.
 * Fails closed on unknown envelopeVersion, unknown keyVersion, malformed/truncated
 * nonce or ciphertext, tampered ciphertext/nonce/AAD, cross-owner, cross-provider,
 * cross-keyId, or cross-purpose replay, and NEVER falls back to plaintext or legacy Base64.
 */
export async function decryptByokSecret(
  envelope: unknown,
  expectedContext: ByokEnvelopeContext,
  keyring: ByokMasterKeyring,
): Promise<string> {
  const validated = validateEnvelopeShape(envelope)

  if (!expectedContext || typeof expectedContext !== 'object') {
    throw new ByokCryptoError('INVALID_AAD', 'Expected BYOK AAD context is required')
  }
  if (!isByokEnvelopePurpose(expectedContext.purpose)) {
    throw new ByokCryptoError('INVALID_AAD', 'Expected BYOK purpose is invalid')
  }
  if (validated.purpose !== expectedContext.purpose) {
    throw new ByokCryptoError('DECRYPTION_FAILED', 'BYOK envelope purpose mismatch')
  }

  const nonceBytes = decodeStrictBase64Url(validated.nonce)
  if (!nonceBytes || nonceBytes.byteLength !== BYOK_NONCE_BYTE_LENGTH) {
    throw new ByokCryptoError('INVALID_ENVELOPE', 'BYOK envelope nonce must decode to exactly 12 bytes')
  }

  const ciphertextBytes = decodeStrictBase64Url(validated.ciphertext)
  if (
    !ciphertextBytes
    || ciphertextBytes.byteLength < BYOK_AUTH_TAG_BYTE_LENGTH + 1
    || ciphertextBytes.byteLength > BYOK_MAX_PLAINTEXT_BYTES + BYOK_AUTH_TAG_BYTE_LENGTH
  ) {
    throw new ByokCryptoError('INVALID_ENVELOPE', 'BYOK envelope ciphertext is malformed or out of bounds')
  }

  const aadBytes = buildCanonicalByokAad({
    purpose: expectedContext.purpose,
    envelopeVersion: validated.envelopeVersion,
    canonicalOwner: expectedContext.canonicalOwner,
    provider: expectedContext.provider,
    keyId: expectedContext.keyId,
    keyVersion: validated.keyVersion,
  })

  const expectedAadDigest = await computeSha256Hex(aadBytes)
  if (!timingSafeEqualHex(validated.aadDigest, expectedAadDigest)) {
    throw new ByokCryptoError('DECRYPTION_FAILED', 'BYOK envelope AAD verification failed')
  }

  const key = await importAesGcmKey(keyring, validated.keyVersion, 'decrypt')

  let decryptedBuffer: ArrayBuffer
  try {
    decryptedBuffer = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: nonceBytes,
        additionalData: aadBytes,
        tagLength: BYOK_AUTH_TAG_BITS,
      },
      key,
      ciphertextBytes,
    )
  }
  catch {
    throw new ByokCryptoError('DECRYPTION_FAILED', 'BYOK envelope failed AES-GCM authentication')
  }

  let plaintext: string
  try {
    plaintext = utf8DecoderStrict.decode(new Uint8Array(decryptedBuffer))
  }
  catch {
    throw new ByokCryptoError('DECRYPTION_FAILED', 'BYOK envelope plaintext is not valid UTF-8')
  }

  if (plaintext.length === 0) {
    throw new ByokCryptoError('DECRYPTION_FAILED', 'BYOK envelope decrypted to empty plaintext')
  }

  return plaintext
}

/**
 * Re-encrypts an existing envelope under `keyring.currentKeyVersion` with a fresh
 * 96-bit random nonce and updated AAD bound to the new `keyVersion`.
 */
export async function rotateByokEnvelope(
  envelope: unknown,
  context: ByokEnvelopeContext,
  keyring: ByokMasterKeyring,
): Promise<ByokEncryptedEnvelope> {
  const plaintext = await decryptByokSecret(envelope, context, keyring)
  return await encryptByokSecret(plaintext, context, keyring)
}

/**
 * Serializes a validated `ByokEncryptedEnvelope` into a canonical pipe-delimited
 * string (`byok1|<keyVersion>|<purpose>|<nonce>|<ciphertext>|<aadDigest>`).
 */
export function serializeByokEnvelope(envelope: ByokEncryptedEnvelope): string {
  const validated = validateEnvelopeShape(envelope)
  return [
    ENVELOPE_STRING_PREFIX,
    String(validated.keyVersion),
    validated.purpose,
    validated.nonce,
    validated.ciphertext,
    validated.aadDigest,
  ].join('|')
}

/**
 * Parses a canonical serialized BYOK envelope string. Rejects plaintext, legacy
 * Base64, calendar `v1.*` envelopes, and any malformed/unknown versions fail-closed.
 */
export function parseByokEnvelope(serialized: unknown): ByokEncryptedEnvelope {
  if (typeof serialized !== 'string' || serialized.length === 0) {
    throw new ByokCryptoError('INVALID_ENVELOPE', 'Serialized BYOK envelope must be a non-empty string')
  }
  const parts = serialized.split('|')
  if (parts.length !== 6) {
    throw new ByokCryptoError('INVALID_ENVELOPE', 'Serialized BYOK envelope format is invalid')
  }
  const [prefix, rawKeyVersion, purpose, nonce, ciphertext, aadDigest] = parts
  if (prefix !== ENVELOPE_STRING_PREFIX) {
    throw new ByokCryptoError('UNSUPPORTED_ENVELOPE_VERSION', 'Unsupported serialized BYOK envelope version prefix')
  }
  if (!rawKeyVersion || !POSITIVE_INT_STRING_REGEX.test(rawKeyVersion)) {
    throw new ByokCryptoError('UNKNOWN_KEY_VERSION', 'Serialized BYOK envelope keyVersion is invalid')
  }
  return validateEnvelopeShape({
    envelopeVersion: BYOK_ENVELOPE_VERSION,
    purpose,
    keyVersion: Number(rawKeyVersion),
    nonce,
    ciphertext,
    aadDigest,
  })
}

/**
 * Formats a masked credential suffix showing ONLY the last 4 visible characters
 * (`****<last4>`), or `'****'` when shorter than 8 characters or invalid.
 * NEVER returns a prefix or full secret.
 */
export function formatMaskedCredentialSuffix(rawSecret: unknown): string {
  if (typeof rawSecret !== 'string') return '****'
  const trimmed = rawSecret.trim()
  if (trimmed.length < 8 || hasWhitespaceOrControlChar(trimmed)) {
    return '****'
  }
  const lastFour = trimmed.slice(-4)
  if (!/^[!-~]{4}$/.test(lastFour)) {
    return '****'
  }
  return `****${lastFour}`
}

/**
 * Projects a write-only BYOK credential input into an allowlisted client-safe summary
 * containing zero plaintext, ciphertext, nonce, or AAD digest fields.
 */
export function projectSafeByokCredentialSummary(
  input: SafeByokCredentialProjectionInput,
): SafeByokCredentialSummary {
  if (!input || typeof input !== 'object') {
    throw new ByokCryptoError('INVALID_PROJECTION_INPUT', 'BYOK credential projection input must be an object')
  }

  const keyId = assertBoundedIdentifier(input.keyId, 'keyId', 128)
  if (!isByokProvider(input.provider)) {
    throw new ByokCryptoError('INVALID_PROJECTION_INPUT', 'BYOK credential provider is invalid')
  }
  const keyVersion = assertValidByokKeyVersion(input.keyVersion)

  if (
    typeof input.credentialGeneration !== 'number'
    || !Number.isSafeInteger(input.credentialGeneration)
    || input.credentialGeneration < 0
  ) {
    throw new ByokCryptoError('INVALID_PROJECTION_INPUT', 'BYOK credentialGeneration must be a non-negative safe integer')
  }

  if (!isByokCredentialStatus(input.status)) {
    throw new ByokCryptoError('INVALID_PROJECTION_INPUT', 'BYOK credential status is invalid')
  }

  if (input.connectionSource !== undefined && !isByokConnectionSource(input.connectionSource)) {
    throw new ByokCryptoError('INVALID_PROJECTION_INPUT', 'BYOK credential connectionSource is invalid')
  }

  const maskedSuffix = input.rawSecret !== undefined
    ? formatMaskedCredentialSuffix(input.rawSecret)
    : (typeof input.maskedSuffix === 'string' && MASKED_SUFFIX_REGEX.test(input.maskedSuffix)
        ? input.maskedSuffix
        : '****')

  const summary: SafeByokCredentialSummary = {
    keyId,
    provider: input.provider,
    providerLabel: BYOK_PROVIDER_LABELS[input.provider],
    maskedSuffix,
    keyVersion,
    credentialGeneration: input.credentialGeneration,
    status: input.status,
    ...(input.connectionSource !== undefined ? { connectionSource: input.connectionSource } : {}),
    ...(typeof input.createdAt === 'number' && Number.isFinite(input.createdAt) ? { createdAt: input.createdAt } : {}),
    ...(typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) ? { updatedAt: input.updatedAt } : {}),
    ...(typeof input.revokedAt === 'number' && Number.isFinite(input.revokedAt) ? { revokedAt: input.revokedAt } : {}),
  }

  return Object.freeze(summary)
}

function toAsciiLower(value: string): string {
  let out = ''
  let lastCopied = 0
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0x41 && code <= 0x5a) {
      if (i > lastCopied) {
        out += value.slice(lastCopied, i)
      }
      out += String.fromCharCode(code + 0x20)
      lastCopied = i + 1
    }
  }
  if (lastCopied === 0) return value
  if (lastCopied < value.length) {
    out += value.slice(lastCopied)
  }
  return out
}

function replaceAllAsciiCaseInsensitive(
  input: string,
  foldedNeedle: string,
  replacement: string,
): string {
  if (foldedNeedle.length === 0 || input.length < foldedNeedle.length) return input
  const foldedInput = toAsciiLower(input)
  let matchIndex = foldedInput.indexOf(foldedNeedle, 0)
  if (matchIndex === -1) return input

  let out = ''
  let cursor = 0
  while (matchIndex !== -1) {
    out += input.slice(cursor, matchIndex) + replacement
    cursor = matchIndex + foldedNeedle.length
    matchIndex = foldedInput.indexOf(foldedNeedle, cursor)
  }
  out += input.slice(cursor)
  return out
}

function replaceAllUnicodeCaseInsensitive(
  input: string,
  lowerNeedle: string,
  replacement: string,
): string {
  if (lowerNeedle.length === 0 || input.length === 0) return input

  const quickLower = input.toLowerCase()
  if (!quickLower.includes(lowerNeedle)) return input

  // Map each UTF-16 code unit in the lowercased string back to its exact
  // [start, end) slice in `input` so surrounding casing, existing [REDACTED]
  // markers, and length-changing Unicode foldings (e.g. U+0130 'İ' -> 'i\u0307')
  // are preserved verbatim.
  let lowered = ''
  const origStarts: number[] = []
  const origEnds: number[] = []
  let allSameLength = true

  for (let i = 0; i < input.length;) {
    const codePoint = input.codePointAt(i)!
    const step = codePoint > 0xffff ? 2 : 1
    const lowerChunk = input.slice(i, i + step).toLowerCase()
    if (lowerChunk.length !== step) {
      allSameLength = false
    }
    for (let j = 0; j < lowerChunk.length; j++) {
      origStarts.push(i)
      origEnds.push(i + step)
    }
    lowered += lowerChunk
    i += step
  }

  // If every code point preserved UTF-16 length (including context-sensitive
  // final sigma 'Σ' -> 'ς'), quickLower aligns 1:1 with `input`.
  if (allSameLength && quickLower.length === input.length) {
    let matchIndex = quickLower.indexOf(lowerNeedle, 0)
    if (matchIndex === -1) return input

    let out = ''
    let cursor = 0
    while (matchIndex !== -1) {
      out += input.slice(cursor, matchIndex) + replacement
      cursor = matchIndex + lowerNeedle.length
      matchIndex = quickLower.indexOf(lowerNeedle, cursor)
    }
    out += input.slice(cursor)
    return out
  }

  // Context-sensitive whole-string lowercasing (e.g. Greek final sigma 'Σ' -> 'ς')
  // preserves 1:1 UTF-16 length with per-code-point lowercasing, so `quickLower`
  // aligns with `origStarts`/`origEnds` even when 'İ' -> 'i\u0307' also expands.
  const searchHaystack = quickLower.length === origStarts.length ? quickLower : lowered
  let matchIndex = searchHaystack.indexOf(lowerNeedle, 0)
  if (matchIndex === -1) return input

  let out = ''
  let origCursor = 0
  while (matchIndex !== -1) {
    const matchOrigStart = origStarts[matchIndex]!
    const matchOrigEnd = origEnds[matchIndex + lowerNeedle.length - 1]!
    if (matchOrigStart >= origCursor) {
      out += input.slice(origCursor, matchOrigStart) + replacement
      origCursor = matchOrigEnd
      matchIndex = searchHaystack.indexOf(lowerNeedle, matchIndex + lowerNeedle.length)
    }
    else {
      matchIndex = searchHaystack.indexOf(lowerNeedle, matchIndex + 1)
    }
  }
  out += input.slice(origCursor)
  return out
}

/**
 * Scrubs exact, trimmed, NFKC-normalized, URI-encoded (both `%XX` and `%xx`),
 * and case-folded variants of all supplied secret values before any error,
 * diagnostic, or upstream response text leaves the transport boundary.
 */
export function redactByokSecretsFromText(
  text: string,
  secrets: readonly (string | null | undefined)[],
): string {
  if (typeof text !== 'string' || text.length === 0 || !Array.isArray(secrets) || secrets.length === 0) {
    return typeof text === 'string' ? text : ''
  }

  const asciiCandidateSet = new Set<string>()
  const unicodeLowerCandidateSet = new Set<string>()
  let hasNonAsciiFoldedCandidate = false

  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.length === 0) continue
    const variants = [
      secret,
      secret.trim(),
      secret.normalize('NFKC'),
      secret.normalize('NFKC').trim(),
    ]
    for (const variant of variants) {
      if (variant.length >= 4) {
        const asciiFolded = toAsciiLower(variant)
        asciiCandidateSet.add(asciiFolded)
        const unicodeLower = variant.toLowerCase()
        if (unicodeLower.length >= 4) {
          unicodeLowerCandidateSet.add(unicodeLower)
          if (unicodeLower !== asciiFolded) {
            hasNonAsciiFoldedCandidate = true
          }
        }
        const encoded = encodeURIComponent(variant)
        if (encoded.length >= 4) {
          const encodedAsciiFolded = toAsciiLower(encoded)
          asciiCandidateSet.add(encodedAsciiFolded)
          unicodeLowerCandidateSet.add(encoded.toLowerCase())
        }
      }
    }
  }

  if (asciiCandidateSet.size === 0) return text

  const asciiCandidates = [...asciiCandidateSet].sort((left, right) => right.length - left.length)
  const unicodeLowerCandidates = [...unicodeLowerCandidateSet]
    .filter(candidate => !'[redacted]'.includes(candidate))
    .sort((left, right) => right.length - left.length)

  const replaceAllAscii = (input: string): string => {
    let current = input
    for (const foldedCandidate of asciiCandidates) {
      current = replaceAllAsciiCaseInsensitive(current, foldedCandidate, '[REDACTED]')
    }
    return current
  }

  const replaceAllUnicode = (input: string): string => {
    let current = input
    for (const lowerCandidate of unicodeLowerCandidates) {
      current = replaceAllUnicodeCaseInsensitive(current, lowerCandidate, '[REDACTED]')
    }
    return current
  }

  let redacted = replaceAllAscii(text)

  const nfkcCheck = redacted.normalize('NFKC')
  if (nfkcCheck !== redacted) {
    const nfkcAsciiRedacted = replaceAllAscii(nfkcCheck)
    if (nfkcAsciiRedacted !== nfkcCheck) {
      redacted = nfkcAsciiRedacted
    }
    else if (
      unicodeLowerCandidates.length > 0
      && (hasNonAsciiFoldedCandidate || nfkcCheck.toLowerCase() !== toAsciiLower(nfkcCheck))
    ) {
      const nfkcUnicodeRedacted = replaceAllUnicode(nfkcCheck)
      if (nfkcUnicodeRedacted !== nfkcCheck) {
        redacted = nfkcUnicodeRedacted
      }
    }
  }

  if (
    unicodeLowerCandidates.length > 0
    && (hasNonAsciiFoldedCandidate || redacted.toLowerCase() !== toAsciiLower(redacted))
  ) {
    redacted = replaceAllUnicode(redacted)
  }

  return redacted
}

/**
 * Derives an RFC 7636 S256 `code_challenge` from a validated PKCE `code_verifier`.
 */
export async function derivePkceS256Challenge(codeVerifier: string): Promise<string> {
  if (typeof codeVerifier !== 'string' || !PKCE_VERIFIER_REGEX.test(codeVerifier)) {
    throw new ByokCryptoError(
      'INVALID_PKCE_INPUT',
      'PKCE code_verifier must be 43-128 RFC 7636 unreserved characters',
    )
  }
  const digest = await crypto.subtle.digest(
    'SHA-256',
    copyBytesToArrayBuffer(utf8Encoder.encode(codeVerifier)),
  )
  return bytesToBase64Url(new Uint8Array(digest))
}

/**
 * Generates a 256-bit cryptographically random OpenRouter PKCE S256 verifier/challenge
 * pair alongside a 256-bit random `state` token and its SHA-256 `stateDigest`.
 */
export async function generatePkceS256Pair(): Promise<OpenRouterPkcePair> {
  const verifierBytes = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(PKCE_VERIFIER_BYTE_LENGTH)))
  const stateBytes = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(PKCE_STATE_BYTE_LENGTH)))

  const codeVerifier = bytesToBase64Url(verifierBytes)
  const codeChallenge = await derivePkceS256Challenge(codeVerifier)
  const state = bytesToBase64Url(stateBytes)
  const stateDigest = await computeSha256Hex(state)

  return Object.freeze({
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: 'S256' as const,
    state,
    stateDigest,
  })
}
