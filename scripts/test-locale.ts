// The app formats counts in the user's locale, which is right for the user. Tests read those counts
// as English digits, so they format in English whatever language the machine uses: an Arabic
// default, for one, writes ١٬٢٣٤ for 1,234.
Number.prototype.toLocaleString = function (
  this: number,
  locales?: Intl.LocalesArgument,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(locales ?? 'en-US', options).format(this)
}

// happy-dom's URL inherits `href` from an internal ancestor prototype instead of defining it as
// an own accessor on `URL.prototype` (violating WHATWG WebIDL). Promote it when missing so
// libraries that capture `Object.getOwnPropertyDescriptor(URL.prototype, 'href')` (e.g.
// Psychoscript >= 0.21) work identically to Node and real browsers.
if (
  typeof URL !== 'undefined' &&
  Object.getOwnPropertyDescriptor(URL.prototype, 'href') === undefined
) {
  let proto: unknown = Object.getPrototypeOf(URL.prototype)
  while (proto !== null && typeof proto === 'object') {
    const desc = Object.getOwnPropertyDescriptor(proto, 'href')
    if (desc !== undefined) {
      Object.defineProperty(URL.prototype, 'href', desc)
      break
    }
    proto = Object.getPrototypeOf(proto)
  }
}

// happy-dom's CSSStyleSheet cannot parse CSS `@layer` rules that Remix 3.5's style manager inserts
// (`@layer rmx {}` + `layerBlock.insertRule(...)`). Real Chromium supports `@layer` natively, so
// feature-detect once and polyfill only when the environment lacks `@layer` block rules.
if (typeof CSSStyleSheet !== 'undefined') {
  const probe = new CSSStyleSheet()
  let supportsLayerBlock = false
  try {
    const idx = probe.insertRule('@layer rmx {}', 0)
    const rule = probe.cssRules[idx] as { cssRules?: unknown; insertRule?: unknown } | undefined
    supportsLayerBlock =
      rule !== undefined && rule.cssRules !== undefined && typeof rule.insertRule === 'function'
  } catch {
    supportsLayerBlock = false
  }
  if (!supportsLayerBlock) {
    type InsertRuleFn = (this: CSSStyleSheet, rule: string, index?: number) => number
    // oxlint-disable-next-line typescript/unbound-method -- re-bound via .call(this) below
    const nativeInsertRule: InsertRuleFn = CSSStyleSheet.prototype.insertRule
    let activeOverride: InsertRuleFn | undefined
    let forwardingFromLayer = false
    let inOverride = false

    const callActiveOverride = (sheet: CSSStyleSheet, rule: string, index?: number): number => {
      if (activeOverride === undefined || inOverride) {
        return baseInsertRule.call(sheet, rule, index)
      }
      inOverride = true
      try {
        return activeOverride.call(sheet, rule, index)
      } finally {
        inOverride = false
      }
    }

    const createLayerBlock = (sheet: CSSStyleSheet, layerRuleText: string) => {
      const nameMatch = /^@layer\s+([^\s{]+)/.exec(layerRuleText.trim())
      const layerName = nameMatch?.[1] ?? ''
      const rules: Array<{ cssText: string }> = []
      return {
        name: layerName,
        cssText: layerRuleText,
        cssRules: rules,
        insertRule(ruleText: string, index = 0): number {
          const at = Math.max(0, Math.min(index, rules.length))
          rules.splice(at, 0, { cssText: ruleText })
          // Notify tests that wrap `CSSStyleSheet.prototype.insertRule` to capture styles,
          // preserving the `@layer <name> { <rule> }` shape Remix 3.4 emitted directly on the sheet.
          if (activeOverride !== undefined && !forwardingFromLayer && !inOverride) {
            forwardingFromLayer = true
            try {
              const wrappedRule =
                layerName !== '' ? `@layer ${layerName} { ${ruleText} }` : ruleText
              callActiveOverride(sheet, wrappedRule, at)
            } catch {
              // Ignore style capture failures in test shims.
            } finally {
              forwardingFromLayer = false
            }
          }
          return at
        },
        deleteRule(index: number): void {
          if (index >= 0 && index < rules.length) {
            rules.splice(index, 1)
          }
        },
      }
    }

    const baseInsertRule: InsertRuleFn = function (
      this: CSSStyleSheet,
      rule: string,
      index?: number,
    ): number {
      if (rule.trimStart().startsWith('@layer')) {
        const list = this.cssRules as unknown as Array<unknown>
        const at = Math.max(0, Math.min(index ?? 0, list.length))
        list.splice(at, 0, createLayerBlock(this, rule))
        return at
      }
      if (forwardingFromLayer) {
        return index ?? 0
      }
      try {
        return nativeInsertRule.call(this, rule, index)
      } catch {
        const list = this.cssRules as unknown as Array<unknown>
        const at = Math.max(0, Math.min(index ?? 0, list.length))
        list.splice(at, 0, { cssText: rule })
        return at
      }
    }

    const wrappedInsertRule: InsertRuleFn = function (
      this: CSSStyleSheet,
      rule: string,
      index?: number,
    ): number {
      if (rule.trimStart().startsWith('@layer')) {
        if (inOverride) {
          return index ?? 0
        }
        const at = baseInsertRule.call(this, rule, index)
        if (activeOverride !== undefined) {
          try {
            callActiveOverride(this, rule, index)
          } catch {
            // Keep the inserted layer block even if a test shim rejects `@layer`.
          }
        }
        return at
      }
      return callActiveOverride(this, rule, index)
    }

    // Intercept test-file overrides (`CSSStyleSheet.prototype.insertRule = ...` and `vi.spyOn`)
    // so `@layer` blocks are still inserted into `sheet.cssRules` while tests observe every rule.
    Object.defineProperty(CSSStyleSheet.prototype, 'insertRule', {
      configurable: true,
      enumerable: true,
      get(): InsertRuleFn {
        return wrappedInsertRule
      },
      set(fn: InsertRuleFn) {
        if (fn === wrappedInsertRule || fn === baseInsertRule) {
          activeOverride = undefined
        } else {
          activeOverride = fn
        }
      },
    })
  }
}
