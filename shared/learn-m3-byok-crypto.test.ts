import { describe, expect, test } from 'vitest'
import {
  BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
  BYOK_ENVELOPE_VERSION,
  BYOK_OPENROUTER_PKCE_VERIFIER_PURPOSE,
  ByokCryptoError,
  buildCanonicalByokAad,
  bytesToBase64Url,
  computeByokAadDigest,
  computeKeyedDigest,
  computeSha256Hex,
  createByokKeyring,
  decodeByokKeyMaterial,
  decryptByokSecret,
  derivePkceS256Challenge,
  encryptByokSecret,
  formatByokKeyVersion,
  formatMaskedCredentialSuffix,
  generatePkceS256Pair,
  parseByokEnvelope,
  parseByokKeyVersion,
  parseByokKeyringFromEnv,
  projectSafeByokCredentialSummary,
  redactByokSecretsFromText,
  rotateByokEnvelope,
  serializeByokEnvelope,
  timingSafeEqualHex,
  type ByokEnvelopeContext,
} from './learn-m3-byok-crypto'

function makeSyntheticKeyBytes(seed: number): Uint8Array {
  return Uint8Array.from({ length: 32 }, (_, index) => (seed + index) & 0xff)
}

function makeSyntheticKeyHex(seed: number): string {
  return Array.from(makeSyntheticKeyBytes(seed), byte => byte.toString(16).padStart(2, '0')).join('')
}

function makeSyntheticKeyBase64(seed: number): string {
  let binary = ''
  for (const byte of makeSyntheticKeyBytes(seed)) binary += String.fromCharCode(byte)
  return btoa(binary)
}

const DEFAULT_CONTEXT: ByokEnvelopeContext = {
  purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
  canonicalOwner: 'user_owner_alpha_01',
  provider: 'openrouter',
  keyId: 'key_cred_0001',
}

const SYNTHETIC_CANARY = 'fixture-canary-cred-9876'

describe('shared/learn-m3-byok-crypto', () => {
  describe('master key material & versioned keyring validation', () => {
    test('accepts exact 32-byte Uint8Array, 64-char hex, padded Base64, and Base64url keys', () => {
      const rawBytes = makeSyntheticKeyBytes(1)
      const hexKey = makeSyntheticKeyHex(1)
      const b64Key = makeSyntheticKeyBase64(1)
      const b64UrlKey = bytesToBase64Url(rawBytes)

      expect(Array.from(decodeByokKeyMaterial(rawBytes))).toEqual(Array.from(rawBytes))
      expect(Array.from(decodeByokKeyMaterial(hexKey))).toEqual(Array.from(rawBytes))
      expect(Array.from(decodeByokKeyMaterial(b64Key))).toEqual(Array.from(rawBytes))
      expect(Array.from(decodeByokKeyMaterial(b64UrlKey))).toEqual(Array.from(rawBytes))
    })

    test('fails closed on missing, short, oversized, malformed, whitespace-padded, or all-zero master keys', () => {
      expect(() => decodeByokKeyMaterial('')).toThrow(ByokCryptoError)
      expect(() => decodeByokKeyMaterial(new Uint8Array(16).fill(1))).toThrow(ByokCryptoError)
      expect(() => decodeByokKeyMaterial(new Uint8Array(33).fill(1))).toThrow(ByokCryptoError)
      expect(() => decodeByokKeyMaterial(new Uint8Array(32))).toThrow(ByokCryptoError)
      expect(() => decodeByokKeyMaterial('00'.repeat(32))).toThrow(ByokCryptoError)
      expect(() => decodeByokKeyMaterial('aabbcc')).toThrow(ByokCryptoError)
      expect(() => decodeByokKeyMaterial(` ${makeSyntheticKeyHex(2)} `)).toThrow(ByokCryptoError)
      expect(() => decodeByokKeyMaterial('not-valid-base64-key!!')).toThrow(ByokCryptoError)
      expect(() => decodeByokKeyMaterial(btoa('short-key'))).toThrow(ByokCryptoError)
    })

    test('rejects non-canonical Base64 and Base64url trailing bits on 32-byte keys and encrypted ciphertexts', async () => {
      const stdAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
      const urlAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

      const flipUnusedTrailingBit = (encoded: string, alphabet: string, charIndex: number): string => {
        const currentChar = encoded[charIndex]!
        const value = alphabet.indexOf(currentChar)
        expect(value).toBeGreaterThanOrEqual(0)
        // Canonical 32-byte (43-char) and 17-byte (23-char) encodings leave 2 trailing zero bits.
        expect(value & 0x03).toBe(0)
        const nonCanonicalChar = alphabet[value | 0x01]!
        return `${encoded.slice(0, charIndex)}${nonCanonicalChar}${encoded.slice(charIndex + 1)}`
      }

      const rawBytes = makeSyntheticKeyBytes(7)
      const paddedB64 = makeSyntheticKeyBase64(7)
      const unpaddedB64 = paddedB64.slice(0, -1)
      const b64Url = bytesToBase64Url(rawBytes)

      const nonCanonicalPaddedB64 = flipUnusedTrailingBit(paddedB64, stdAlphabet, 42)
      const nonCanonicalUnpaddedB64 = flipUnusedTrailingBit(unpaddedB64, stdAlphabet, 42)
      const nonCanonicalB64Url = flipUnusedTrailingBit(b64Url, urlAlphabet, 42)

      // Prove atob() would otherwise decode them to the exact same bytes.
      expect(atob(nonCanonicalPaddedB64)).toBe(atob(paddedB64))
      expect(atob(`${nonCanonicalUnpaddedB64}=`)).toBe(atob(paddedB64))

      expect(() => decodeByokKeyMaterial(nonCanonicalPaddedB64)).toThrow(ByokCryptoError)
      expect(() => decodeByokKeyMaterial(nonCanonicalUnpaddedB64)).toThrow(ByokCryptoError)
      expect(() => decodeByokKeyMaterial(nonCanonicalB64Url)).toThrow(ByokCryptoError)

      // 1-byte plaintext -> 17-byte AES-GCM ciphertext+tag -> 23 Base64url chars (2 unused trailing bits).
      const keyring = createByokKeyring({
        currentKeyVersion: 1,
        keys: { 1: rawBytes },
      })
      const oneByteEnvelope = await encryptByokSecret('x', DEFAULT_CONTEXT, keyring)
      expect(oneByteEnvelope.ciphertext.length).toBe(23)

      const nonCanonicalCiphertext = flipUnusedTrailingBit(oneByteEnvelope.ciphertext, urlAlphabet, 22)
      expect(nonCanonicalCiphertext).not.toBe(oneByteEnvelope.ciphertext)

      await expect(
        decryptByokSecret({ ...oneByteEnvelope, ciphertext: nonCanonicalCiphertext }, DEFAULT_CONTEXT, keyring),
      ).rejects.toMatchObject({
        name: 'ByokCryptoError',
        code: 'INVALID_ENVELOPE',
      })
    })

    test('fails closed on invalid keyVersion values and missing currentKeyVersion in keyring', () => {
      expect(() => createByokKeyring({
        currentKeyVersion: 0,
        keys: { 1: makeSyntheticKeyBytes(1) },
      })).toThrow(ByokCryptoError)

      expect(() => createByokKeyring({
        currentKeyVersion: -1,
        keys: { 1: makeSyntheticKeyBytes(1) },
      })).toThrow(ByokCryptoError)

      expect(() => createByokKeyring({
        currentKeyVersion: 2,
        keys: { 1: makeSyntheticKeyBytes(1) },
      })).toThrow(ByokCryptoError)

      expect(() => createByokKeyring({
        currentKeyVersion: 1,
        keys: { '01': makeSyntheticKeyBytes(1) },
      })).toThrow(ByokCryptoError)

      expect(formatByokKeyVersion(3)).toBe('v3')
      expect(parseByokKeyVersion('v3')).toBe(3)
      expect(parseByokKeyVersion('3')).toBe(3)
      expect(() => parseByokKeyVersion('v0')).toThrow(ByokCryptoError)
      expect(() => parseByokKeyVersion('v-2')).toThrow(ByokCryptoError)
    })

    test('parses env keyring with single key or multi-version rotation map and rejects conflicts', () => {
      const envKeyring = parseByokKeyringFromEnv({
        BYOK_KEY_ENCRYPTION_KEY: makeSyntheticKeyBase64(2),
        BYOK_KEY_ENCRYPTION_KEY_VERSION: '2',
        BYOK_KEY_ENCRYPTION_KEYS_JSON: JSON.stringify({
          1: makeSyntheticKeyHex(1),
          2: makeSyntheticKeyBase64(2),
        }),
      })

      expect(envKeyring.currentKeyVersion).toBe(2)
      expect(Object.keys(envKeyring.keysByVersion)).toEqual(['1', '2'])

      expect(() => parseByokKeyringFromEnv({})).toThrow(ByokCryptoError)
      expect(() => parseByokKeyringFromEnv({
        BYOK_KEY_ENCRYPTION_KEY: makeSyntheticKeyHex(9),
        BYOK_KEY_ENCRYPTION_KEY_VERSION: 2,
        BYOK_KEY_ENCRYPTION_KEYS_JSON: JSON.stringify({ 2: makeSyntheticKeyHex(2) }),
      })).toThrow(ByokCryptoError)
    })
  })

  describe('AES-256-GCM envelope encryption, AAD binding, and negative tampering regressions', () => {
    test('round-trips secret with unique 96-bit nonces per encryption and zero plaintext in envelope', async () => {
      const keyring = createByokKeyring({
        currentKeyVersion: 1,
        keys: { 1: makeSyntheticKeyBytes(10) },
      })

      const first = await encryptByokSecret(SYNTHETIC_CANARY, DEFAULT_CONTEXT, keyring)
      const second = await encryptByokSecret(SYNTHETIC_CANARY, DEFAULT_CONTEXT, keyring)

      expect(first.envelopeVersion).toBe(BYOK_ENVELOPE_VERSION)
      expect(first.keyVersion).toBe(1)
      expect(first.nonce).not.toBe(second.nonce)
      expect(first.ciphertext).not.toBe(second.ciphertext)
      expect(first.aadDigest).toBe(second.aadDigest)
      expect(JSON.stringify(first)).not.toContain(SYNTHETIC_CANARY)

      const serialized = serializeByokEnvelope(first)
      expect(serialized).not.toContain(SYNTHETIC_CANARY)
      const parsed = parseByokEnvelope(serialized)
      expect(parsed).toEqual(first)

      await expect(decryptByokSecret(first, DEFAULT_CONTEXT, keyring)).resolves.toBe(SYNTHETIC_CANARY)
      await expect(decryptByokSecret(second, DEFAULT_CONTEXT, keyring)).resolves.toBe(SYNTHETIC_CANARY)
    })

    test('fails authentication on altered ciphertext, altered nonce, and altered AAD digest', async () => {
      const keyring = createByokKeyring({
        currentKeyVersion: 1,
        keys: { 1: makeSyntheticKeyBytes(20) },
      })
      const envelope = await encryptByokSecret(SYNTHETIC_CANARY, DEFAULT_CONTEXT, keyring)

      const flipLastBase64UrlChar = (value: string) =>
        `${value.slice(0, -1)}${value.endsWith('A') ? 'B' : 'A'}`

      const tamperedCiphertext = {
        ...envelope,
        ciphertext: flipLastBase64UrlChar(envelope.ciphertext),
      }
      const tamperedNonce = {
        ...envelope,
        nonce: flipLastBase64UrlChar(envelope.nonce),
      }
      const tamperedAadDigest = {
        ...envelope,
        aadDigest: `${envelope.aadDigest.slice(0, -1)}${envelope.aadDigest.endsWith('a') ? 'b' : 'a'}`,
      }

      await expect(decryptByokSecret(tamperedCiphertext, DEFAULT_CONTEXT, keyring)).rejects.toMatchObject({
        name: 'ByokCryptoError',
      })
      await expect(decryptByokSecret(tamperedNonce, DEFAULT_CONTEXT, keyring)).rejects.toMatchObject({
        name: 'ByokCryptoError',
      })
      await expect(decryptByokSecret(tamperedAadDigest, DEFAULT_CONTEXT, keyring)).rejects.toMatchObject({
        name: 'ByokCryptoError',
        code: 'DECRYPTION_FAILED',
      })
    })

    test('fails authentication on cross-owner, cross-provider, cross-keyId, and cross-purpose replay (even with recomputed aadDigest)', async () => {
      const keyring = createByokKeyring({
        currentKeyVersion: 1,
        keys: { 1: makeSyntheticKeyBytes(30) },
      })
      const envelope = await encryptByokSecret(SYNTHETIC_CANARY, DEFAULT_CONTEXT, keyring)

      const replayContexts: ByokEnvelopeContext[] = [
        { ...DEFAULT_CONTEXT, canonicalOwner: 'user_owner_beta_02' },
        { ...DEFAULT_CONTEXT, provider: 'openai' },
        { ...DEFAULT_CONTEXT, keyId: 'key_cred_0002' },
        { ...DEFAULT_CONTEXT, purpose: BYOK_OPENROUTER_PKCE_VERIFIER_PURPOSE },
      ]

      for (const replayContext of replayContexts) {
        // 1. Direct replay with original envelope
        await expect(decryptByokSecret(envelope, replayContext, keyring)).rejects.toMatchObject({
          name: 'ByokCryptoError',
          code: 'DECRYPTION_FAILED',
        })

        // 2. Forged envelope metadata matching replayContext's aadDigest & purpose
        //    must STILL fail AES-GCM tag verification cryptographically!
        const forgedDigest = await computeByokAadDigest({
          ...replayContext,
          envelopeVersion: BYOK_ENVELOPE_VERSION,
          keyVersion: envelope.keyVersion,
        })
        const forgedEnvelope = {
          ...envelope,
          purpose: replayContext.purpose,
          aadDigest: forgedDigest,
        }
        await expect(decryptByokSecret(forgedEnvelope, replayContext, keyring)).rejects.toMatchObject({
          name: 'ByokCryptoError',
          code: 'DECRYPTION_FAILED',
        })
      }
    })

    test('canonical AAD framing prevents boundary collisions across fields', () => {
      const aadA = buildCanonicalByokAad({
        purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
        envelopeVersion: 1,
        canonicalOwner: 'owner|openrouter',
        provider: 'openai',
        keyId: 'key-1',
        keyVersion: 1,
      })
      const aadB = buildCanonicalByokAad({
        purpose: BYOK_CREDENTIAL_ENVELOPE_PURPOSE,
        envelopeVersion: 1,
        canonicalOwner: 'owner',
        provider: 'openai',
        keyId: 'openrouter|key-1',
        keyVersion: 1,
      })

      expect(Buffer.from(aadA).equals(Buffer.from(aadB))).toBe(false)
    })

    test('fails closed on unknown envelopeVersion, unknown keyVersion, truncated nonce/ciphertext, plaintext, and legacy Base64', async () => {
      const keyring = createByokKeyring({
        currentKeyVersion: 1,
        keys: { 1: makeSyntheticKeyBytes(40) },
      })
      const envelope = await encryptByokSecret(SYNTHETIC_CANARY, DEFAULT_CONTEXT, keyring)

      // Unknown envelopeVersion
      await expect(
        decryptByokSecret({ ...envelope, envelopeVersion: 2 }, DEFAULT_CONTEXT, keyring),
      ).rejects.toMatchObject({ code: 'UNSUPPORTED_ENVELOPE_VERSION' })

      // Unknown keyVersion
      await expect(
        decryptByokSecret({ ...envelope, keyVersion: 99 }, DEFAULT_CONTEXT, keyring),
      ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' })

      const forgedKeyVersionDigest = await computeByokAadDigest({
        ...DEFAULT_CONTEXT,
        envelopeVersion: 1,
        keyVersion: 99,
      })
      await expect(
        decryptByokSecret({ ...envelope, keyVersion: 99, aadDigest: forgedKeyVersionDigest }, DEFAULT_CONTEXT, keyring),
      ).rejects.toMatchObject({ code: 'UNKNOWN_KEY_VERSION' })

      // Truncated nonce (8 bytes instead of 12)
      await expect(
        decryptByokSecret({ ...envelope, nonce: bytesToBase64Url(new Uint8Array(8).fill(1)) }, DEFAULT_CONTEXT, keyring),
      ).rejects.toMatchObject({ code: 'INVALID_ENVELOPE' })

      // Truncated ciphertext (only 16 bytes — missing plaintext)
      await expect(
        decryptByokSecret({ ...envelope, ciphertext: bytesToBase64Url(new Uint8Array(16).fill(2)) }, DEFAULT_CONTEXT, keyring),
      ).rejects.toMatchObject({ code: 'INVALID_ENVELOPE' })

      // Plaintext string, legacy Base64 string, calendar v1.* string — ZERO fallback!
      await expect(decryptByokSecret(SYNTHETIC_CANARY, DEFAULT_CONTEXT, keyring)).rejects.toMatchObject({
        code: 'INVALID_ENVELOPE',
      })
      await expect(decryptByokSecret(btoa(SYNTHETIC_CANARY), DEFAULT_CONTEXT, keyring)).rejects.toMatchObject({
        code: 'INVALID_ENVELOPE',
      })
      await expect(
        decryptByokSecret(`v1.${btoa('123456789012')}.${btoa('legacy-ciphertext')}`, DEFAULT_CONTEXT, keyring),
      ).rejects.toMatchObject({ code: 'INVALID_ENVELOPE' })

      expect(() => parseByokEnvelope(SYNTHETIC_CANARY)).toThrow(ByokCryptoError)
      expect(() => parseByokEnvelope(btoa(SYNTHETIC_CANARY))).toThrow(ByokCryptoError)
      expect(() => parseByokEnvelope('v1.abc.def')).toThrow(ByokCryptoError)

      // Pre-decode length & Base64url character bounds enforced inside validateEnvelopeShape / parseByokEnvelope
      expect(() => parseByokEnvelope(
        `byok1|1|${BYOK_CREDENTIAL_ENVELOPE_PURPOSE}|${'A'.repeat(15)}|${envelope.ciphertext}|${envelope.aadDigest}`,
      )).toThrow(ByokCryptoError)
      expect(() => parseByokEnvelope(
        `byok1|1|${BYOK_CREDENTIAL_ENVELOPE_PURPOSE}|${'A'.repeat(17)}|${envelope.ciphertext}|${envelope.aadDigest}`,
      )).toThrow(ByokCryptoError)
      expect(() => parseByokEnvelope(
        `byok1|1|${BYOK_CREDENTIAL_ENVELOPE_PURPOSE}|${'A'.repeat(15)}+|${envelope.ciphertext}|${envelope.aadDigest}`,
      )).toThrow(ByokCryptoError)
      expect(() => parseByokEnvelope(
        `byok1|1|${BYOK_CREDENTIAL_ENVELOPE_PURPOSE}|${envelope.nonce}|${'A'.repeat(22)}|${envelope.aadDigest}`,
      )).toThrow(ByokCryptoError)
      expect(() => parseByokEnvelope(
        `byok1|1|${BYOK_CREDENTIAL_ENVELOPE_PURPOSE}|${envelope.nonce}|${'A'.repeat(21_868)}|${envelope.aadDigest}`,
      )).toThrow(ByokCryptoError)
      expect(() => parseByokEnvelope(
        `byok1|1|${BYOK_CREDENTIAL_ENVELOPE_PURPOSE}|${envelope.nonce}|${'A'.repeat(23)}/|${envelope.aadDigest}`,
      )).toThrow(ByokCryptoError)
    })

    test('supports zero-downtime multi-version key rotation and rejects retired key versions', async () => {
      const keyringV1 = createByokKeyring({
        currentKeyVersion: 1,
        keys: { 1: makeSyntheticKeyBytes(50) },
      })
      const envelopeV1 = await encryptByokSecret(SYNTHETIC_CANARY, DEFAULT_CONTEXT, keyringV1)
      expect(envelopeV1.keyVersion).toBe(1)

      // Introduce v2 while keeping v1 for reads
      const keyringV1AndV2 = createByokKeyring({
        currentKeyVersion: 2,
        keys: {
          1: makeSyntheticKeyBytes(50),
          2: makeSyntheticKeyBytes(60),
        },
      })

      // New writes encrypt under currentKeyVersion = 2
      const freshV2 = await encryptByokSecret(SYNTHETIC_CANARY, DEFAULT_CONTEXT, keyringV1AndV2)
      expect(freshV2.keyVersion).toBe(2)

      // Existing v1 envelopes still decrypt cleanly
      await expect(decryptByokSecret(envelopeV1, DEFAULT_CONTEXT, keyringV1AndV2)).resolves.toBe(SYNTHETIC_CANARY)
      await expect(decryptByokSecret(freshV2, DEFAULT_CONTEXT, keyringV1AndV2)).resolves.toBe(SYNTHETIC_CANARY)

      // Rotate v1 envelope to v2
      const rotatedV2 = await rotateByokEnvelope(envelopeV1, DEFAULT_CONTEXT, keyringV1AndV2)
      expect(rotatedV2.keyVersion).toBe(2)
      expect(rotatedV2.nonce).not.toBe(envelopeV1.nonce)
      expect(rotatedV2.aadDigest).not.toBe(envelopeV1.aadDigest)

      // Retire v1 from keyring: rotated v2 still decrypts, old v1 fails closed with UNKNOWN_KEY_VERSION
      const keyringV2Only = createByokKeyring({
        currentKeyVersion: 2,
        keys: { 2: makeSyntheticKeyBytes(60) },
      })
      await expect(decryptByokSecret(rotatedV2, DEFAULT_CONTEXT, keyringV2Only)).resolves.toBe(SYNTHETIC_CANARY)
      await expect(decryptByokSecret(envelopeV1, DEFAULT_CONTEXT, keyringV2Only)).rejects.toMatchObject({
        code: 'UNKNOWN_KEY_VERSION',
      })

      // Cross-keyVersion replay must fail AAD authentication even if both versions held identical key bytes
      const sameBytesKeyring = createByokKeyring({
        currentKeyVersion: 2,
        keys: {
          1: makeSyntheticKeyBytes(50),
          2: makeSyntheticKeyBytes(50),
        },
      })
      const forgedV2Digest = await computeByokAadDigest({
        ...DEFAULT_CONTEXT,
        envelopeVersion: 1,
        keyVersion: 2,
      })
      await expect(
        decryptByokSecret({ ...envelopeV1, keyVersion: 2, aadDigest: forgedV2Digest }, DEFAULT_CONTEXT, sameBytesKeyring),
      ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' })
    })
  })

  describe('masked projections and canary scrubbing', () => {
    test('formatMaskedCredentialSuffix returns only last 4 visible chars or **** for short/invalid secrets', () => {
      expect(formatMaskedCredentialSuffix(SYNTHETIC_CANARY)).toBe('****9876')
      expect(formatMaskedCredentialSuffix('short')).toBe('****')
      expect(formatMaskedCredentialSuffix('1234567')).toBe('****')
      expect(formatMaskedCredentialSuffix('has space 9876')).toBe('****')
      expect(formatMaskedCredentialSuffix('')).toBe('****')
      expect(formatMaskedCredentialSuffix(null)).toBe('****')
      expect(formatMaskedCredentialSuffix(undefined)).toBe('****')
    })

    test('projectSafeByokCredentialSummary strips write-only secret, ciphertext, nonce, and aadDigest', () => {
      const projection = projectSafeByokCredentialSummary({
        keyId: 'key_cred_0001',
        provider: 'openrouter',
        keyVersion: 2,
        credentialGeneration: 3,
        status: 'active',
        connectionSource: 'openrouter_pkce',
        rawSecret: SYNTHETIC_CANARY,
        ...({
          ciphertext: 'should-never-appear-ciphertext',
          nonce: 'should-never-appear-nonce',
          aadDigest: 'should-never-appear-digest',
          plaintext: SYNTHETIC_CANARY,
        } as Record<string, unknown>),
      })

      expect(projection).toEqual({
        keyId: 'key_cred_0001',
        provider: 'openrouter',
        providerLabel: 'OpenRouter',
        maskedSuffix: '****9876',
        keyVersion: 2,
        credentialGeneration: 3,
        status: 'active',
        connectionSource: 'openrouter_pkce',
      })

      const serialized = JSON.stringify(projection)
      expect(serialized).not.toContain(SYNTHETIC_CANARY)
      expect(serialized).not.toContain('fixture-canary')
      expect(serialized).not.toContain('ciphertext')
      expect(serialized).not.toContain('nonce')
      expect(serialized).not.toContain('aadDigest')
    })

    test('redactByokSecretsFromText scrubs exact, trimmed, URI-encoded, and NFKC-equivalent secret forms', () => {
      const nfkcSecret = 'ｆｉｘｔｕｒｅ-canary-7777'
      const asciiSecret = nfkcSecret.normalize('NFKC')

      const sample = [
        `raw=${SYNTHETIC_CANARY}`,
        `encoded=${encodeURIComponent(SYNTHETIC_CANARY)}`,
        `nfkc=${nfkcSecret}`,
        `ascii=${asciiSecret}`,
      ].join(' ')

      const scrubbed = redactByokSecretsFromText(sample, [`  ${SYNTHETIC_CANARY}  `, nfkcSecret])
      expect(scrubbed).not.toContain(SYNTHETIC_CANARY)
      expect(scrubbed).not.toContain(asciiSecret)
      expect(scrubbed).not.toContain(nfkcSecret)
      expect(scrubbed).toContain('[REDACTED]')
    })

    test('redactByokSecretsFromText scrubs uppercase, lowercase, mixed-case, lowercase %xx URL-encoded, and non-ASCII case-folded secrets while preserving surrounding casing', () => {
      const slashSecret = 'Fixture/Canary+Cred=9876'
      const upperEncoded = encodeURIComponent(slashSecret) // Fixture%2FCanary%2BCred%3D9876
      const lowerEncoded = upperEncoded.toLowerCase() // fixture%2fcanary%2bcred%3d9876
      const mixedEncoded = 'FiXtUrE%2fCaNaRy%2BCrEd%3d9876'

      const asciiSample = [
        `Error: Upper=${slashSecret.toUpperCase()}`,
        `Lower=${slashSecret.toLowerCase()}`,
        'Mixed=FiXtUrE/CaNaRy+CrEd=9876',
        `PctUpper=${upperEncoded}`,
        `PctLower=${lowerEncoded}`,
        `PctMixed=${mixedEncoded}`,
        'Done',
      ].join(' ')

      const asciiScrubbed = redactByokSecretsFromText(asciiSample, [slashSecret])
      expect(asciiScrubbed).toBe(
        'Error: Upper=[REDACTED] Lower=[REDACTED] Mixed=[REDACTED] PctUpper=[REDACTED] PctLower=[REDACTED] PctMixed=[REDACTED] Done',
      )

      // Non-ASCII Unicode case folding fallback (e.g. Ü <-> ü) preserves exact
      // surrounding diagnostic casing and existing [REDACTED] markers
      const nonAsciiSecret = 'Ümlaut-Canary-9876'
      const nonAsciiScrubbed = redactByokSecretsFromText(
        'Leaked: ümlaut-canary-9876 and ÜMLAUT-CANARY-9876',
        [nonAsciiSecret],
      )
      expect(nonAsciiScrubbed).toBe('Leaked: [REDACTED] and [REDACTED]')

      // Combined ASCII + existing [REDACTED] + non-ASCII secrets keep original casing
      const combinedScrubbed = redactByokSecretsFromText(
        `Error: [REDACTED] Prefix ümlaut-canary-9876 Mid ${slashSecret.toUpperCase()} Suffix`,
        [slashSecret, nonAsciiSecret],
      )
      expect(combinedScrubbed).toBe('Error: [REDACTED] Prefix [REDACTED] Mid [REDACTED] Suffix')

      // Length-expanding Unicode case-folding (U+0130 'İ' -> 'i\u0307') preserves surrounding casing
      const dottedISecret = 'i\u0307stanbul-Canary-9876'
      const dottedIScrubbed = redactByokSecretsFromText(
        'Header İSTANBUL-CANARY-9876 Footer',
        [dottedISecret],
      )
      expect(dottedIScrubbed).toBe('Header [REDACTED] Footer')

      // Combined U+0130 'İ' + Greek final sigma ('ΟΔΟΣ' -> 'οδος') exercises span-mapped quickLower without exact-match bypass
      const greekFinalSigmaSecret = 'οδος'
      const dottedIAndSigmaScrubbed = redactByokSecretsFromText(
        'Header İ Prefix ΟΔΟΣ Suffix [REDACTED]',
        [greekFinalSigmaSecret],
      )
      expect(dottedIAndSigmaScrubbed).toBe('Header İ Prefix [REDACTED] Suffix [REDACTED]')

      // Benign text with ligatures and accents remains untouched (no false-positive change)
      const benign = 'Benign ﬁligree CAFÉ output'
      expect(redactByokSecretsFromText(benign, [slashSecret, nonAsciiSecret])).toBe(benign)
    })
  })

  describe('OpenRouter PKCE S256 and digest helpers', () => {
    test('generates 256-bit random S256 verifier/challenge and state/stateDigest pairs', async () => {
      const first = await generatePkceS256Pair()
      const second = await generatePkceS256Pair()

      expect(first.codeChallengeMethod).toBe('S256')
      expect(first.codeVerifier.length).toBeGreaterThanOrEqual(43)
      expect(first.codeVerifier.length).toBeLessThanOrEqual(128)
      expect(first.codeVerifier).toMatch(/^[A-Za-z0-9_-]+$/)
      expect(first.codeChallenge).toBe(await derivePkceS256Challenge(first.codeVerifier))
      expect(first.stateDigest).toBe(await computeSha256Hex(first.state))
      expect(first.stateDigest).toMatch(/^[0-9a-f]{64}$/)
      expect(first.codeVerifier).not.toBe(second.codeVerifier)
      expect(first.state).not.toBe(second.state)

      await expect(derivePkceS256Challenge('too-short')).rejects.toMatchObject({
        code: 'INVALID_PKCE_INPUT',
      })
    })

    test('computeKeyedDigest and timingSafeEqualHex produce deterministic HMAC-SHA-256 digests', async () => {
      const digestA = await computeKeyedDigest('fixture-hmac-key', 'payload-one')
      const digestB = await computeKeyedDigest('fixture-hmac-key', 'payload-one')
      const digestC = await computeKeyedDigest('fixture-hmac-key', 'payload-two')

      expect(digestA).toMatch(/^[0-9a-f]{64}$/)
      expect(timingSafeEqualHex(digestA, digestB)).toBe(true)
      expect(timingSafeEqualHex(digestA, digestC)).toBe(false)
      expect(timingSafeEqualHex(digestA, '')).toBe(false)
      await expect(computeKeyedDigest('', 'payload')).rejects.toMatchObject({
        code: 'INVALID_KEY_MATERIAL',
      })
    })
  })
})
