export function canonicalPrivacyJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalPrivacyJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalPrivacyJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export async function privacyDigest(value: unknown) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalPrivacyJson(value)))
  return `sha256:${[...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}
