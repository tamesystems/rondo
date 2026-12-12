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
  }
}

export default plugin
