import { ConvexError } from 'convex/values'
import { messageSigningSecret } from './learnV2MessageProvenance'

const encoder = new TextEncoder()
const nonceLength = 12
const maxCursorLength = 65_536

export function isInvalidPaginationCursor(error: unknown) {
  return error instanceof Error && error.message.includes('InvalidCursor')
    || error instanceof ConvexError && typeof error.data === 'object' && error.data !== null
      && 'isConvexSystemError' in error.data && error.data.isConvexSystemError === true
      && 'paginationError' in error.data && error.data.paginationError === 'InvalidCursor'
}

function base64Url(bytes: Uint8Array) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')
}

async function cursorKeys(scope: string, ownerId: string) {
  const secret = messageSigningSecret()
  if (!secret) throw new Error('Cursor signing is unavailable')
  const hmac = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const keyBytes = await crypto.subtle.sign('HMAC', hmac, encoder.encode(JSON.stringify(['owner-cursor-key.v1', scope, ownerId])))
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt', 'decrypt'])
  return { key, hmac, additionalData: encoder.encode(JSON.stringify([scope, ownerId])) }
}

export async function sealOwnerCursor(scope: string, ownerId: string, payload: string) {
  const { key, hmac, additionalData } = await cursorKeys(scope, ownerId)
  // Repeated query results use the same token. The nonce commits to the complete payload under a separate key.
  const iv = (await crypto.subtle.sign('HMAC', hmac, encoder.encode(JSON.stringify(['owner-cursor-nonce.v1', scope, ownerId, payload])))).slice(0, nonceLength)
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, encoder.encode(payload)))
  const bytes = new Uint8Array(nonceLength + ciphertext.length)
  bytes.set(new Uint8Array(iv))
  bytes.set(ciphertext, nonceLength)
  return `${scope}:${base64Url(bytes)}`
}

export async function openOwnerCursor(scope: string, ownerId: string, cursor: string) {
  const prefix = `${scope}:`
  if (!cursor.startsWith(prefix) || cursor.length > maxCursorLength) return null
  const payload = cursor.slice(prefix.length)
  if (!/^[A-Za-z0-9_-]+$/u.test(payload) || payload.length % 4 === 1) return null
  const bytes = Uint8Array.from(atob(payload.replace(/-/gu, '+').replace(/_/gu, '/')), char => char.charCodeAt(0))
  if (bytes.length <= nonceLength + 16 || base64Url(bytes) !== payload) return null
  const { key, additionalData } = await cursorKeys(scope, ownerId)
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, nonceLength), additionalData }, key, bytes.subarray(nonceLength))
    return new TextDecoder().decode(plain)
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'OperationError') throw error
    return null
  }
}
