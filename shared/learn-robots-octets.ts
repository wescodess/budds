const UNRESERVED_OCTET = /^[A-Za-z0-9._~-]$/

// RFC 9309 compares URI octets after decoding percent-encoded unreserved
// characters. Reserved/non-ASCII octets stay escaped and hex is canonicalized
// so equivalent paths cannot disagree only by escape spelling.
export function normalizeRobotsOctets(value: string) {
  const encoded = [...value].map((character) => {
    if (character.charCodeAt(0) <= 0x7f) return character
    return [...new TextEncoder().encode(character)]
      .map(octet => `%${octet.toString(16).padStart(2, '0').toUpperCase()}`)
      .join('')
  }).join('')
  return encoded.replace(/%([0-9a-fA-F]{2})/g, (match, hex: string) => {
    const character = String.fromCharCode(Number.parseInt(hex, 16))
    return UNRESERVED_OCTET.test(character) ? character : `%${hex.toUpperCase()}`
  })
}
