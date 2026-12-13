interface Rule {
  readonly meta: Record<string, unknown>
  create(context: {
    report(entry: { node: unknown; messageId: string }): void
  }): Record<string, (node: unknown) => void>
}

declare const plugin: {
  readonly meta: { readonly name: string }
  readonly rules: {
    readonly 'no-process-env': Rule
    readonly 'no-tls-disable': Rule
    readonly 'operator-copy-hygiene': Rule
    readonly 'no-hidden-file-input': Rule
    readonly 'no-blocking-multi-fetch-in-ui': Rule
    readonly 'no-hidden-loading-in-empty-branch': Rule
    readonly 'no-raw-native-controls': Rule
    readonly 'no-adhoc-toggle-or-tab': Rule
    readonly 'no-raw-hex-colors': Rule
  }
}

export default plugin
