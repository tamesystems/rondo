import { css } from 'remix/component'

import { darkColor } from '@tamesystems/rondo-ui'

/**
 * Keeps the public site header tabs and focus rings on BRAND.md Bright Teal (`#38A3C7`)
 * in dark mode instead of the shared shell's warm-gold header link.
 *
 * Put this on an element inside the one that carries `darkThemeScope`, never on the same element:
 * every `css()` class is its own cascade layer, so there layer order would pick the winner, while
 * a nearer ancestor always wins by inheritance. Screen only, so print keeps the light palette.
 */
export const darkTealAccent = css({
  '@media screen': {
    '--e1-action': darkColor.action,
    '--e1-actionHover': darkColor.actionHover,
    '--e1-brand': darkColor.brand,
    '--e1-brandHover': darkColor.brandHover,
    '--e1-brandTint': darkColor.brandTint,
    '--e1-brandTintStrong': darkColor.brandTintStrong,
    '--e1-focus': darkColor.focus,
    '--e1-accent': darkColor.accent,
    '--e1-headerLink': darkColor.action,
    '--e1-headerAccent': darkColor.action,
  },
})
