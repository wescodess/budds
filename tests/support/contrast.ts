import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export type Rgb = [number, number, number]

const appCss = readFileSync(resolve(process.cwd(), 'app/assets/css/tailwind.css'), 'utf8')
const tailwindTheme = readFileSync(resolve(process.cwd(), 'node_modules/tailwindcss/theme.css'), 'utf8')

const toLinear = (channel: number) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
const toGamma = (channel: number) => channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055
const clamp = (value: number) => Math.min(1, Math.max(0, value))

function oklchToSrgb(lightness: number, chroma: number, hue: number): Rgb {
  const a = chroma * Math.cos((hue * Math.PI) / 180)
  const b = chroma * Math.sin((hue * Math.PI) / 180)
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map(channel => toGamma(clamp(channel))) as Rgb
}

export function parseColor(value: string): Rgb {
  const color = value.trim()
  const hex = color.match(/^#([0-9a-f]{6})$/i)?.[1]
  if (hex) return [0, 2, 4].map(index => parseInt(hex.slice(index, index + 2), 16) / 255) as Rgb
  const rgb = color.match(/^rgb\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*\)$/)
  if (rgb) return rgb.slice(1).map(channel => Number(channel) / 255) as Rgb
  const oklch = color.match(/^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)$/)
  if (oklch) return oklchToSrgb(Number(oklch[1]) / (oklch[2] ? 100 : 1), Number(oklch[3]), Number(oklch[4]))
  throw new Error(`Unsupported colour ${value}`)
}

export function composite(foreground: Rgb, alpha: number, background: Rgb): Rgb {
  return foreground.map((channel, index) => channel * alpha + background[index]! * (1 - alpha)) as Rgb
}

export function contrastRatio(a: Rgb, b: Rgb) {
  const luminance = ([red, green, blue]: Rgb) => 0.2126 * toLinear(red) + 0.7152 * toLinear(green) + 0.0722 * toLinear(blue)
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (high + 0.05) / (low + 0.05)
}

export function appToken(scope: ':root' | '.dark', name: string) {
  const start = appCss.indexOf(`\n${scope} {`)
  const block = appCss.slice(start, appCss.indexOf('\n}', start + 1))
  const value = [...block.matchAll(new RegExp(`--${name}: (oklch\\([^)]*\\));`, 'g'))].at(-1)?.[1]
  if (!value) throw new Error(`Missing ${scope} --${name}`)
  return value
}

export function tailwindColor(name: string) {
  const value = tailwindTheme.match(new RegExp(`--color-${name}: (oklch\\([^)]*\\));`))?.[1]
  if (!value) throw new Error(`Missing Tailwind --color-${name}`)
  return value
}
