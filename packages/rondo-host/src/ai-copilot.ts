import { parseAisEndpoint } from './ais-wire.ts'

// Vendor-neutral BYO-LLM client for the In-Studio AI Co-Pilot sidebar.
// Lives in `@tamesystems/rondo-host` so all HTTP transport stays behind the host boundary.
// Supports OpenAI-compatible gateways (OpenAI, OCI GenAI, Azure, vLLM, LiteLLM),
// Anthropic Messages API, and local Ollama instances.

const COPILOT_TIMEOUT_MS = 45_000
const COPILOT_RESPONSE_BYTES_MAX = 262_144

export type AiCopilotProvider = 'openai-compatible' | 'anthropic' | 'ollama'

export interface AiCopilotConfig {
  readonly provider: AiCopilotProvider
  /** Base URL (e.g. `https://api.openai.com/v1`, `https://api.anthropic.com`, `http://localhost:11434`). */
  readonly baseUrl: string
  readonly model: string
  /** Optional API key (required for cloud providers; omitted for local Ollama). */
  readonly apiKey?: string | undefined
}

export interface AiCopilotMessage {
  readonly role: 'system' | 'user' | 'assistant'
  readonly content: string
}

export interface AiCopilotRequestOptions {
  readonly fetch?: typeof globalThis.fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly signal?: AbortSignal | undefined
}

export interface AiCopilotReply {
  readonly text: string
  readonly jsonProposal?: string | undefined
  readonly model?: string | undefined
}

export const AI_COPILOT_PRESETS: Readonly<
  Record<
    AiCopilotProvider,
    {
      readonly label: string
      readonly defaultBaseUrl: string
      readonly defaultModel: string
      readonly requiresKey: boolean
    }
  >
> = {
  'openai-compatible': {
    label: 'OpenAI / OCI GenAI / Azure Gateway',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    requiresKey: true,
  },
  anthropic: {
    label: 'Anthropic Claude',
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-5',
    requiresKey: true,
  },
  ollama: {
    label: 'Local Ollama (No Cloud Key)',
    defaultBaseUrl: 'http://localhost:11434',
    defaultModel: 'qwen2.5-coder:14b',
    requiresKey: false,
  },
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isLocalhostUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'
  } catch {
    return false
  }
}

function normalizeProviderBaseUrl(config: AiCopilotConfig): string {
  const allowHttp = config.provider === 'ollama' || isLocalhostUrl(config.baseUrl)
  return parseAisEndpoint(config.baseUrl, { allowInsecureHttp: allowHttp })
}

function buildProviderRequest(
  config: AiCopilotConfig,
  messages: readonly AiCopilotMessage[],
): { readonly url: string; readonly headers: Record<string, string>; readonly body: string } {
  const base = normalizeProviderBaseUrl(config)
  const model = config.model.trim()
  if (model === '') {
    throw new Error('Choose an AI model name before sending a Co-Pilot prompt.')
  }
  const key = config.apiKey?.trim() ?? ''
  if (config.provider === 'anthropic') {
    if (key === '') {
      throw new Error('Enter an Anthropic API key before calling Claude.')
    }
    const systemPrompt = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n')
    const chatMessages = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role, content: m.content }))
    const url = base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`
    return {
      url,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        ...(systemPrompt ? { system: systemPrompt } : {}),
        messages: chatMessages,
      }),
    }
  }
  if (config.provider === 'ollama') {
    return {
      url: `${base}/api/chat`,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
      }),
    }
  }
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`
  return {
    url,
    headers: {
      'Content-Type': 'application/json',
      ...(key !== '' ? { Authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
    }),
  }
}

function parseAnthropicText(body: Record<string, unknown>): string | undefined {
  const content = Array.isArray(body.content) ? body.content : []
  const chunks = content
    .filter((item): item is Record<string, unknown> => isPlainRecord(item) && item.type === 'text')
    .map((item) => (typeof item.text === 'string' ? item.text : ''))
    .filter((text) => text !== '')
  return chunks.length > 0 ? chunks.join('\n') : undefined
}

function parseOpenAiText(body: Record<string, unknown>): string | undefined {
  const choices = Array.isArray(body.choices) ? body.choices : []
  const first = isPlainRecord(choices[0]) ? choices[0] : undefined
  const msg = isPlainRecord(first?.message) ? first.message : undefined
  return typeof msg?.content === 'string' && msg.content.trim() !== '' ? msg.content : undefined
}

function parseProviderReplyText(provider: AiCopilotProvider, body: unknown): string {
  if (!isPlainRecord(body)) {
    throw new Error('AI provider returned an unexpected response format.')
  }
  let text: string | undefined
  if (provider === 'anthropic') {
    text = parseAnthropicText(body)
  } else if (provider === 'ollama') {
    const msg = isPlainRecord(body.message) ? body.message : undefined
    text = typeof msg?.content === 'string' && msg.content.trim() !== '' ? msg.content : undefined
  } else {
    text = parseOpenAiText(body)
  }
  if (text === undefined) {
    throw new Error('AI provider returned an empty message.')
  }
  return text
}

function isValidJsonText(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object'
  } catch {
    return false
  }
}

/** Extracts a JSON `StackPatch[]` or `StackSpec` block from a prose + fenced-code LLM reply. */
export function extractJsonBlockFromCopilotReply(text: string): string | undefined {
  const trimmed = text.trim()
  if (trimmed === '') {
    return undefined
  }
  const fencedMatches = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)]
  for (let i = fencedMatches.length - 1; i >= 0; i -= 1) {
    const candidate = fencedMatches[i]?.[1]?.trim() ?? ''
    if (candidate !== '' && isValidJsonText(candidate)) {
      return candidate
    }
  }
  if ((trimmed.startsWith('[') || trimmed.startsWith('{')) && isValidJsonText(trimmed)) {
    return trimmed
  }
  return undefined
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const text = await response.text()
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new Error('AI provider response exceeded the safety size limit.')
  }
  return text
}

async function postCopilotJson(
  req: { readonly url: string; readonly headers: Record<string, string>; readonly body: string },
  options: AiCopilotRequestOptions,
): Promise<Response> {
  const fetcher = options.fetch ?? globalThis.fetch
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  options.signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? COPILOT_TIMEOUT_MS)
  try {
    return await fetcher(req.url, {
      method: 'POST',
      headers: req.headers,
      body: req.body,
      signal: controller.signal,
    })
  } catch (caught: unknown) {
    if (options.signal?.aborted) {
      throw new Error('AI Co-Pilot request was cancelled.')
    }
    const detail = caught instanceof Error ? caught.message : String(caught)
    throw new Error(`Could not reach AI provider: ${detail}`)
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
  }
}

/** Sends a grounded Stack authoring conversation to the configured BYO-LLM provider. */
export async function requestAiCopilotReply(
  config: AiCopilotConfig,
  messages: readonly AiCopilotMessage[],
  options: AiCopilotRequestOptions = {},
): Promise<AiCopilotReply> {
  const req = buildProviderRequest(config, messages)
  const response = await postCopilotJson(req, options)
  const rawText = await readBoundedText(response, COPILOT_RESPONSE_BYTES_MAX)
  if (!response.ok) {
    const summary = rawText.trim().slice(0, 240)
    throw new Error(
      `AI provider returned HTTP ${response.status}: ${summary || response.statusText}`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText) as unknown
  } catch {
    throw new Error('AI provider response was not valid JSON.')
  }
  const replyText = parseProviderReplyText(config.provider, parsed)
  const jsonProposal = extractJsonBlockFromCopilotReply(replyText)
  return {
    text: replyText,
    ...(jsonProposal !== undefined ? { jsonProposal } : {}),
    model: config.model.trim(),
  }
}
