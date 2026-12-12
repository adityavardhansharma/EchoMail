// EchoMail's monochrome greys (desktop tokens), mapped to the phone: the screen base is the window grey in dark
// and white in light; sheets, the dock and cards sit on raised.
import { useColorScheme } from 'nitro-ui-renderer'
import geistRegular from './assets/fonts/Geist-Regular.ttf'
import geistMedium from './assets/fonts/Geist-Medium.ttf'
import geistSemi from './assets/fonts/Geist-SemiBold.ttf'
import monoRegular from './assets/fonts/GeistMono-Regular.ttf'
import monoMedium from './assets/fonts/GeistMono-Medium.ttf'

export type Theme = {
  dark: boolean
  base: number
  raised: number
  key: number
  well: number
  lift: number
  line: number
  edge: number
  ink: number
  inkSoft: number
  inkFaint: number
  primary: number
  onPrimary: number
  overlay: number
}

const dark: Theme = {
  dark: true,
  base: 0x0b0b0cff,
  raised: 0x19191cff,
  key: 0x1f1f23ff,
  well: 0x0e0e10ff,
  lift: 0x26262bff,
  line: 0x232327ff,
  edge: 0x33333aff,
  ink: 0xededefff,
  inkSoft: 0xa0a0a8ff,
  inkFaint: 0x7d7d86ff,
  primary: 0xe6e6eaff,
  onPrimary: 0x0b0b0cff,
  overlay: 0x0b0b0ccc,
}

const light: Theme = {
  dark: false,
  base: 0xffffffff,
  raised: 0xf7f7f8ff,
  key: 0xffffffff,
  well: 0xf4f4f6ff,
  lift: 0xececefff,
  line: 0xe7e7eaff,
  edge: 0xd3d3d8ff,
  ink: 0x111113ff,
  inkSoft: 0x55555cff,
  inkFaint: 0x6e6e76ff,
  primary: 0x111113ff,
  onPrimary: 0xffffffff,
  overlay: 0x11111352,
}

export function useTheme(): Theme {
  return useColorScheme() === 'light' ? light : dark
}

export const fonts = {
  regular: geistRegular,
  medium: geistMedium,
  semibold: geistSemi,
  mono: monoRegular,
  monoMedium: monoMedium,
}

/** Corner radii, from the canvas's shape rule. */
export const radius = { key: 5, md: 8, row: 14, lg: 12, card: 16, sheet: 30, pill: 999 }
