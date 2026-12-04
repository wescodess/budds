interface Rgb { r: number, g: number, b: number }

function hexToRgb(hex: string): Rgb {
  const m = hex.replace('#', '')
  const n = m.length === 3 ? m.split('').map(c => c + c).join('') : m
  const int = parseInt(n, 16)
  return { r: (int >> 16) & 255, g: (int >> 8) & 255, b: int & 255 }
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const ch = (x: number, y: number) => Math.round(x * (1 - t) + y * t)
  return { r: ch(a.r, b.r), g: ch(a.g, b.g), b: ch(a.b, b.b) }
}

function rgb({ r, g, b }: Rgb, alpha?: number) {
  return `rgb(${r} ${g} ${b}${alpha === undefined ? '' : ` / ${alpha}`})`
}

function mix(a: Rgb, b: Rgb, t: number, alpha?: number) {
  return rgb(mixRgb(a, b, t), alpha)
}

const DARK_INPUT_ALPHA = 0.41
const DARK_LABEL: Rgb = { r: 11, g: 11, b: 11 }
const LIGHT_LABEL: Rgb = { r: 255, g: 255, b: 255 }
const LABEL_TARGET = 4.6
const HOVER_ALPHA = 0.9
const FILL_STEP = 0.02

function linear(channel: number) {
  const c = channel / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

function relativeLuminance({ r, g, b }: Rgb) {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

function contrastRatio(a: Rgb, b: Rgb) {
  const [high, low] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [number, number]
  return (high + 0.05) / (low + 0.05)
}

function blend(top: Rgb, alpha: number, bottom: Rgb): Rgb {
  const ch = (x: number, y: number) => x * alpha + y * (1 - alpha)
  return { r: ch(top.r, bottom.r), g: ch(top.g, bottom.g), b: ch(top.b, bottom.b) }
}

function toHex({ r, g, b }: Rgb) {
  return `#${[r, g, b].map(c => Math.round(c).toString(16).padStart(2, '0')).join('')}`
}

function primaryLabelStates(fill: Rgb, label: Rgb, surfaces: Rgb[]) {
  return [
    contrastRatio(label, fill),
    ...surfaces.flatMap((surface) => {
      const hoverFill = blend(fill, HOVER_ALPHA, surface)
      return [contrastRatio(label, hoverFill), contrastRatio(blend(label, HOVER_ALPHA, surface), hoverFill)]
    }),
  ]
}

function readablePrimary(hex: string, surfaces: Rgb[]) {
  const tint = hexToRgb(hex)
  const options = [DARK_LABEL, LIGHT_LABEL].map((label) => {
    const pole = label === DARK_LABEL ? LIGHT_LABEL : DARK_LABEL
    let step = 0
    let fill = tint
    while (Math.min(...primaryLabelStates(fill, label, surfaces)) < LABEL_TARGET && step * FILL_STEP < 1) {
      step += 1
      fill = mixRgb(tint, pole, step * FILL_STEP)
    }
    return { fill, label, step }
  })
  const best = options.reduce((a, b) => b.step < a.step || (b.step === a.step && contrastRatio(b.label, tint) > contrastRatio(a.label, tint)) ? b : a)
  return { fill: toHex(best.fill), foreground: toHex(best.label) }
}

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
  const text = isDarkMode ? '#fbfbf8' : '#221f1b'
  const mutedText = isDarkMode ? '#aca294' : '#6c645f'
  const surfaces = {
    background: mixRgb(palette.background, tint, palette.backgroundMix),
    card: mixRgb(palette.card, tint, palette.cardMix),
    popover: mixRgb(palette.popover, tint, palette.cardMix),
    secondary: mixRgb(palette.secondary, tint, palette.mutedMix),
    muted: mixRgb(palette.muted, tint, palette.mutedMix),
    sidebar: mixRgb(palette.sidebar, tint, palette.sidebarMix),
  }
  const primary = readablePrimary(hex, Object.values(surfaces))
  return {
    '--foreground': text,
    '--primary': primary.fill,
    '--primary-foreground': primary.foreground,
    '--ring': hex,
    '--card-foreground': text,
    '--popover-foreground': text,
    '--secondary': rgb(surfaces.secondary),
    '--secondary-foreground': text,
    '--sidebar-primary': primary.fill,
    '--sidebar-primary-foreground': primary.foreground,
    '--sidebar-ring': hex,
    '--background': rgb(surfaces.background),
    '--card': rgb(surfaces.card),
    '--popover': rgb(surfaces.popover),
    '--muted': rgb(surfaces.muted),
    '--muted-foreground': mutedText,
    '--accent': mix(palette.accent, tint, palette.accentMix),
    '--accent-foreground': text,
    '--input': mix(palette.input, tint, palette.inputMix, isDarkMode ? DARK_INPUT_ALPHA : undefined),
    '--sidebar': rgb(surfaces.sidebar),
    '--sidebar-foreground': text,
    '--sidebar-accent': mix(palette.sidebarAccent, tint, palette.accentMix),
    '--sidebar-accent-foreground': text,
    '--border': mix(palette.border, tint, palette.borderMix),
    '--sidebar-border': mix(palette.border, tint, palette.borderMix),
  }
}
