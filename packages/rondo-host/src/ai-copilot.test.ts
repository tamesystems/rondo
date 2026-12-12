import { describe, expect, it, vi } from 'vite-plus/test'

import {
  extractJsonBlockFromCopilotReply,
  requestAiCopilotReply,
  resolveDefaultAiCopilotConfig,
} from './ai-copilot.ts'

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('AI Co-Pilot BYO-LLM client', () => {
  it('extracts JSON patch arrays from fenced markdown or raw JSON replies', () => {
    const fenced =
      'Here is your new card:\n```json\n[{"op":"setMeta","title":"Cycle Count"}]\n```\nDone!'
    expect(extractJsonBlockFromCopilotReply(fenced)).toBe(
      '[{"op":"setMeta","title":"Cycle Count"}]',
    )
    expect(extractJsonBlockFromCopilotReply('[{"op":"setMeta","title":"Raw"}]')).toBe(
      '[{"op":"setMeta","title":"Raw"}]',
    )
    expect(extractJsonBlockFromCopilotReply('Just plain advice without JSON.')).toBeUndefined()
  })

  it('calls OpenAI-compatible, Anthropic, and local Ollama endpoints and rejects remote HTTP', async () => {
    const calls: { url: string; auth: string | null }[] = []
    const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      let url: string
      if (typeof input === 'string') {
        url = input
      } else if (input instanceof URL) {
        url = input.href
      } else {
        url = input.url
      }
      const hdrs = new Headers(init?.headers)
      calls.push({ url, auth: hdrs.get('Authorization') ?? hdrs.get('x-api-key') })
      if (url.endsWith('/v1/messages')) {
        return jsonResp({
          content: [{ type: 'text', text: '```json\n[{"op":"setMeta","title":"Claude"}]\n```' }],
        })
      }
      if (url.endsWith('/api/chat')) {
        return jsonResp({
          message: { content: '```json\n[{"op":"setMeta","title":"Ollama"}]\n```' },
        })
      }
      return jsonResp({
        choices: [
          {
            message: { content: '```json\n[{"op":"setMeta","title":"OpenAI"}]\n```' },
          },
        ],
      })
    })

    const oa = await requestAiCopilotReply(
      {
        provider: 'openai-compatible',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4.1',
        apiKey: 'sk-test',
      },
      [{ role: 'user', content: 'Rename app' }],
      { fetch: fetcher },
    )
    expect(oa.jsonProposal).toBe('[{"op":"setMeta","title":"OpenAI"}]')

    const claude = await requestAiCopilotReply(
      {
        provider: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        model: 'claude-sonnet-4-5',
        apiKey: 'ant-test',
      },
      [
        { role: 'system', content: 'Catalog' },
        { role: 'user', content: 'Rename app' },
      ],
      { fetch: fetcher },
    )
    expect(claude.jsonProposal).toBe('[{"op":"setMeta","title":"Claude"}]')

    const ollama = await requestAiCopilotReply(
      {
        provider: 'ollama',
        baseUrl: 'http://localhost:11434',
        model: 'qwen2.5-coder:14b',
      },
      [{ role: 'user', content: 'Rename app' }],
      { fetch: fetcher },
    )
    expect(ollama.jsonProposal).toBe('[{"op":"setMeta","title":"Ollama"}]')

    expect(calls.map((c) => c.url)).toEqual([
      'https://api.openai.com/v1/chat/completions',
      'https://api.anthropic.com/v1/messages',
      'http://localhost:11434/api/chat',
    ])

    await expect(
      requestAiCopilotReply(
        {
          provider: 'openai-compatible',
          baseUrl: 'http://remote.insecure.example/v1',
          model: 'gpt-4.1',
          apiKey: 'sk-test',
        },
        [{ role: 'user', content: 'hi' }],
        { fetch: fetcher },
      ),
    ).rejects.toThrow(/HTTPS/i)
  })

  it('supports Azure OpenAI & OCI GenAI enterprise presets and resolves build-time gateway defaults without keys', async () => {
    const defaults = resolveDefaultAiCopilotConfig({
      VITE_AI_COPILOT_PROVIDER: 'azure-openai',
      VITE_AI_COPILOT_BASE_URL: 'https://corp-ai.openai.azure.com',
      VITE_AI_COPILOT_MODEL: 'rondo-gpt41',
      VITE_AI_COPILOT_API_VERSION: '2025-01-01-preview',
      VITE_AI_COPILOT_LOCK_ENDPOINT: 'true',
    })
    expect(defaults.managed).toBe(true)
    expect(defaults.lockEndpoint).toBe(true)
    expect(defaults.config).toEqual({
      provider: 'azure-openai',
      baseUrl: 'https://corp-ai.openai.azure.com',
      model: 'rondo-gpt41',
      apiVersion: '2025-01-01-preview',
    })

    const captured: { url: string; apiKey: string | null; auth: string | null }[] = []
    const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      let url: string
      if (typeof input === 'string') {
        url = input
      } else {
        url = input instanceof URL ? input.href : input.url
      }
      const hdrs = new Headers(init?.headers)
      captured.push({ url, apiKey: hdrs.get('api-key'), auth: hdrs.get('Authorization') })
      return jsonResp({
        choices: [{ message: { content: '```json\n[{"op":"setMeta","title":"Corporate"}]\n```' } }],
      })
    })

    const az = await requestAiCopilotReply(
      { ...defaults.config, apiKey: 'az-secret' },
      [{ role: 'user', content: 'Add card' }],
      { fetch: fetcher },
    )
    expect(az.jsonProposal).toBe('[{"op":"setMeta","title":"Corporate"}]')

    const oci = await requestAiCopilotReply(
      {
        provider: 'oci-genai',
        baseUrl:
          'https://inference.generativeai.us-chicago-1.oci.oraclecloud.com/20231130/actions/v1',
        model: 'meta.llama-3.3-70b-instruct',
        apiKey: 'oci-token',
      },
      [{ role: 'user', content: 'Add card' }],
      { fetch: fetcher },
    )
    expect(oci.jsonProposal).toBe('[{"op":"setMeta","title":"Corporate"}]')

    expect(captured).toEqual([
      {
        url: 'https://corp-ai.openai.azure.com/openai/deployments/rondo-gpt41/chat/completions?api-version=2025-01-01-preview',
        apiKey: 'az-secret',
        auth: null,
      },
      {
        url: 'https://inference.generativeai.us-chicago-1.oci.oraclecloud.com/20231130/actions/v1/chat/completions',
        apiKey: null,
        auth: 'Bearer oci-token',
      },
    ])
  })
})
