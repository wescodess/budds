export type OpenCheckDestination = {
  href: string
  topicLabel?: string | null
}

export const LEARN_TODAY_FALLBACK_HREF = '/app/learn'

const ORIGIN = 'https://budds.invalid'
const ENCODED_SEPARATOR = /%(?:2f|5c)/i
const MAX_TOPIC_LABEL_LENGTH = 240

function hasControlOrBackslash(value: string) {
  for (const character of value) {
    const code = character.charCodeAt(0)
    if (code <= 0x1F || code === 0x7F || character === '\\') return true
  }
  return false
}

export function safeOpenCheckHref(href: unknown): string | null {
  if (typeof href !== 'string' || !href.startsWith('/') || href.startsWith('//') || hasControlOrBackslash(href)) {
    return null
  }
  const rawPath = href.split(/[?#]/, 1)[0] ?? ''
  if ((rawPath !== '/app/learn' && !rawPath.startsWith('/app/learn/'))
    || rawPath.split('/').some(segment => segment === '.' || segment === '..')) {
    return null
  }
  try {
    const url = new URL(href, ORIGIN)
    if (url.origin !== ORIGIN || url.username || url.password) return null
    if (ENCODED_SEPARATOR.test(url.pathname) || (url.pathname !== '/app/learn' && !url.pathname.startsWith('/app/learn/'))) {
      return null
    }
    return `${url.pathname}${url.search}${url.hash}`
  }
  catch {
    return null
  }
}

export function sanitizeOpenCheckTopicLabel(topicLabel: unknown): string | null {
  if (typeof topicLabel !== 'string') return null
  let cleaned = ''
  for (const character of topicLabel) {
    const code = character.charCodeAt(0)
    if (code <= 0x1F || code === 0x7F) cleaned += ' '
    else cleaned += character
  }
  const normalized = cleaned.replace(/\s+/g, ' ').trim()
  if (!normalized) return null
  return normalized.length > MAX_TOPIC_LABEL_LENGTH ? normalized.slice(0, MAX_TOPIC_LABEL_LENGTH).trimEnd() : normalized
}

export function normalizeOpenCheckDestination(input: unknown): OpenCheckDestination | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const record = input as Record<string, unknown>
  const href = safeOpenCheckHref(record.href)
  if (!href) return null
  const topicLabel = sanitizeOpenCheckTopicLabel(record.topicLabel)
  return topicLabel ? { href, topicLabel } : { href }
}
