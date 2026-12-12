import { describe, expect, it, vi } from 'vite-plus/test'

import { openGitPullRequest } from './git-provider.ts'

function requestUrlOf(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input
  }
  return input instanceof URL ? input.href : input.url
}

function jsonReply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('Direct Git Provider PR adapter', () => {
  it('creates a branch, commits files, and opens a GitHub Pull Request', async () => {
    const calls: { method: string; url: string }[] = []
    const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = requestUrlOf(input)
      const method = init?.method ?? 'GET'
      calls.push({ method, url })
      if (url.endsWith('/git/ref/heads/main')) {
        return jsonReply({ object: { sha: 'abc123sha' } })
      }
      if (url.endsWith('/git/refs')) {
        return jsonReply({ ref: 'refs/heads/rondo/inv-1.1.0' }, 201)
      }
      if (url.includes('/contents/')) {
        return jsonReply({ content: { sha: 'file-sha' } }, 201)
      }
      if (url.endsWith('/pulls')) {
        return jsonReply({ number: 42, html_url: 'https://github.com/acme/e1-stacks/pull/42' }, 201)
      }
      return jsonReply({}, 404)
    })

    const res = await openGitPullRequest(
      {
        provider: 'github',
        repository: 'acme/e1-stacks',
        baseBranch: 'main',
        headBranch: 'rondo/inv-1.1.0',
        commitMessage: 'chore(stacks): promote inv-transfer v1.1.0',
        title: 'Promote inv-transfer v1.1.0 to PY',
        description: 'Automated Rondo Studio promotion bundle.',
        token: 'ghp_secret_test',
        files: {
          'stacks/inv/stack.json': '{"version":1}',
          'stacks/inv/CHANGELOG.md': '# 1.1.0',
        },
      },
      { fetch: fetcher },
    )

    expect(res).toEqual({
      provider: 'github',
      url: 'https://github.com/acme/e1-stacks/pull/42',
      number: 42,
      branch: 'rondo/inv-1.1.0',
      filesCommitted: 2,
    })
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET https://api.github.com/repos/acme/e1-stacks/git/ref/heads/main',
      'POST https://api.github.com/repos/acme/e1-stacks/git/refs',
      'PUT https://api.github.com/repos/acme/e1-stacks/contents/stacks/inv/CHANGELOG.md',
      'PUT https://api.github.com/repos/acme/e1-stacks/contents/stacks/inv/stack.json',
      'POST https://api.github.com/repos/acme/e1-stacks/pulls',
    ])
  })

  it('supports GitLab Merge Requests and Azure DevOps Pull Requests and enforces HTTPS', async () => {
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = requestUrlOf(input)
      if (url.includes('/repository/commits')) {
        return jsonReply({ id: 'gl-commit' }, 201)
      }
      if (url.includes('/merge_requests')) {
        return jsonReply({ iid: 17, web_url: 'https://gitlab.com/acme/stacks/-/merge_requests/17' })
      }
      if (url.includes('/refs?filter=')) {
        return jsonReply({ value: [{ objectId: 'az-sha-1' }] })
      }
      if (url.includes('/pushes?')) {
        return jsonReply({ pushId: 9 }, 201)
      }
      if (url.includes('/pullrequests?')) {
        return jsonReply({
          pullRequestId: 88,
          url: 'https://dev.azure.com/acme/erp/_git/stacks/pullrequest/88',
        })
      }
      return jsonReply({}, 404)
    })

    const gl = await openGitPullRequest(
      {
        provider: 'gitlab',
        repository: 'acme/stacks',
        baseBranch: 'main',
        headBranch: 'rondo/v1',
        commitMessage: 'promote',
        title: 'Promote',
        description: 'desc',
        token: 'glpat-test',
        files: { 'stack.json': '{}' },
      },
      { fetch: fetcher },
    )
    expect(gl.number).toBe(17)
    expect(gl.url).toContain('merge_requests/17')

    const az = await openGitPullRequest(
      {
        provider: 'azure-devops',
        apiBaseUrl: 'https://dev.azure.com/acme',
        repository: 'erp/stacks',
        baseBranch: 'main',
        headBranch: 'rondo/v1',
        commitMessage: 'promote',
        title: 'Promote',
        description: 'desc',
        token: 'az-pat',
        files: { 'stack.json': '{}' },
      },
      { fetch: fetcher },
    )
    expect(az.number).toBe(88)
    expect(az.url).toContain('pullrequest/88')

    await expect(
      openGitPullRequest(
        {
          provider: 'github',
          apiBaseUrl: 'http://insecure.example.com',
          repository: 'acme/stacks',
          baseBranch: 'main',
          headBranch: 'rondo/v1',
          commitMessage: 'promote',
          title: 'Promote',
          description: 'desc',
          token: 'tok',
          files: { 'stack.json': '{}' },
        },
        { fetch: fetcher },
      ),
    ).rejects.toThrow(/HTTPS/i)
  })
})
