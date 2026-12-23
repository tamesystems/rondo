import { css } from 'remix/component'

import { tokens } from '@tamesystems/rondo-ui'

/**
 * Redwood's dark theme paints actions warm gold, which sits beside amber warnings and reads as one.
 * BRAND.md gives dark surfaces a teal accent instead, drawn here from Kento's teal brand scale.
 *
 * Put this on an element inside the one that carries `darkThemeScope`, never on the same element:
 * every `css()` class is its own cascade layer, so there layer order would pick the winner, while
 * a nearer ancestor always wins by inheritance. Screen only, so print keeps the light palette.
 */
export const darkTealAccent = css({
  '@media screen': {
    '--e1-action': tokens['palette.brand.80'],
    '--e1-actionHover': tokens['palette.brand.90'],
    '--e1-brand': tokens['palette.brand.70'],
    '--e1-brandHover': tokens['palette.brand.60'],
    '--e1-brandTint': tokens['palette.brand.170'],
    '--e1-brandTintStrong': tokens['palette.brand.150'],
    '--e1-focus': tokens['palette.brand.70'],
    '--e1-accent': tokens['palette.brand.80'],
    '--e1-headerLink': tokens['palette.brand.80'],
    '--e1-headerAccent': tokens['palette.brand.80'],
  },
})
