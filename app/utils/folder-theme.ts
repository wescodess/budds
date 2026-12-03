interface Rgb { r: number, g: number, b: number }

function hexToRgb(hex: string): Rgb {
  const m = hex.replace('#', '')
  const n = m.length === 3 ? m.split('').map(c => c + c).join('') : m
  const int = parseInt(n, 16)
  return { r: (int >> 16) & 255, g: (int >> 8) & 255, b: int & 255 }
}

function mix(a: Rgb, b: Rgb, t: number, alpha?: number) {
  const ch = (x: number, y: number) => Math.round(x * (1 - t) + y * t)
  return `rgb(${ch(a.r, b.r)} ${ch(a.g, b.g)} ${ch(a.b, b.b)}${alpha === undefined ? '' : ` / ${alpha}`})`
}

const DARK_INPUT_ALPHA = 0.41

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

export function folderThemeVars(hex: string, isDarkMode: boolean): Record<string, string> {
  const tint = hexToRgb(hex)
  const palette = isDarkMode
    ? {
        background: { r: 12, g: 12, b: 14 },
        card: { r: 28, g: 25, b: 23 },
        popover: { r: 28, g: 25, b: 23 },
        secondary: { r: 34, g: 30, b: 28 },
        muted: { r: 38, g: 34, b: 31 },
        accent: { r: 52, g: 46, b: 42 },
        input: { r: 255, g: 255, b: 255 },
        sidebar: { r: 18, g: 16, b: 15 },
        sidebarAccent: { r: 42, g: 38, b: 34 },
        border: { r: 88, g: 80, b: 73 },
        backgroundMix: clamp(0.22 - ((0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b) / 255) * 0.14, 0.06, 0.22),
        cardMix: clamp(0.24 - ((0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b) / 255) * 0.14, 0.08, 0.24),
        mutedMix: clamp(0.28 - ((0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b) / 255) * 0.14, 0.1, 0.28),
        accentMix: clamp(0.34 - ((0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b) / 255) * 0.16, 0.14, 0.34),
        inputMix: clamp(0.13 - ((0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b) / 255) * 0.06, 0.05, 0.13),
        sidebarMix: clamp(0.24 - ((0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b) / 255) * 0.16, 0.08, 0.24),
        borderMix: clamp(0.36 - ((0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b) / 255) * 0.12, 0.14, 0.36),
      }
    : {
        background: { r: 247, g: 244, b: 239 },
        card: { r: 255, g: 251, b: 246 },
        popover: { r: 255, g: 250, b: 244 },
        secondary: { r: 243, g: 236, b: 229 },
        muted: { r: 240, g: 233, b: 225 },
        accent: { r: 235, g: 225, b: 214 },
        input: { r: 122, g: 118, b: 114 },
        sidebar: { r: 244, g: 238, b: 231 },
        sidebarAccent: { r: 236, g: 227, b: 217 },
        border: { r: 214, g: 205, b: 194 },
        backgroundMix: clamp(0.08 + ((0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b) / 255) * 0.04, 0.08, 0.14),
        cardMix: clamp(0.06 + ((0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b) / 255) * 0.03, 0.06, 0.12),
        mutedMix: clamp(0.1 + ((0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b) / 255) * 0.04, 0.1, 0.18),
        accentMix: clamp(0.16 + ((0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b) / 255) * 0.04, 0.16, 0.24),
        inputMix: clamp(0.11 + ((0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b) / 255) * 0.04, 0.11, 0.19),
        sidebarMix: clamp(0.09 + ((0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b) / 255) * 0.04, 0.09, 0.16),
        borderMix: clamp(0.14 + ((0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b) / 255) * 0.04, 0.14, 0.22),
      }
  const luminance = (0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b) / 255
  const fg = luminance > 0.55 ? '#0b0b0b' : '#ffffff'
  const text = isDarkMode ? '#fbfbf8' : '#221f1b'
  const mutedText = isDarkMode ? '#aca294' : '#746b60'
  return {
    '--foreground': text,
    '--primary': hex,
    '--primary-foreground': fg,
    '--ring': hex,
    '--card-foreground': text,
    '--popover-foreground': text,
    '--secondary': mix(palette.secondary, tint, palette.mutedMix),
    '--secondary-foreground': text,
    '--sidebar-primary': hex,
    '--sidebar-primary-foreground': fg,
    '--sidebar-ring': hex,
    '--background': mix(palette.background, tint, palette.backgroundMix),
    '--card': mix(palette.card, tint, palette.cardMix),
    '--popover': mix(palette.popover, tint, palette.cardMix),
    '--muted': mix(palette.muted, tint, palette.mutedMix),
    '--muted-foreground': mutedText,
    '--accent': mix(palette.accent, tint, palette.accentMix),
    '--accent-foreground': text,
    '--input': mix(palette.input, tint, palette.inputMix, isDarkMode ? DARK_INPUT_ALPHA : undefined),
    '--sidebar': mix(palette.sidebar, tint, palette.sidebarMix),
    '--sidebar-foreground': text,
    '--sidebar-accent': mix(palette.sidebarAccent, tint, palette.accentMix),
    '--sidebar-accent-foreground': text,
    '--border': mix(palette.border, tint, palette.borderMix),
    '--sidebar-border': mix(palette.border, tint, palette.borderMix),
  }
}
