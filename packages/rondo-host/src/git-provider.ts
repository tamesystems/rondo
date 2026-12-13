import { parseAisEndpoint } from '@tamesystems/jde-wire'

// Direct Git Provider Sync adapter (Phase 19).
// Pushes canonical `buildGitStackBundle()` files to a new branch and opens a Pull Request /
// Merge Request on GitHub, GitLab, or Azure DevOps. Operator PAT/OAuth tokens live strictly in
// memory and are never persisted to storage or serialized into StackSpec JSON.

const GIT_TIMEOUT_MS = 30_000

export type GitProviderKind = 'github' | 'gitlab' | 'azure-devops'

export interface OpenGitPullRequestInput {
  readonly provider: GitProviderKind
  /** Optional custom enterprise API origin (e.g. `https://git.corp.com/api/v3` or `https://dev.azure.com/my-org`). */
  readonly apiBaseUrl?: string | undefined
  /** GitHub `owner/repo`, GitLab `group/project`, or Azure DevOps `project/repo`. */
  readonly repository: string
  readonly baseBranch: string
  readonly headBranch: string
  readonly commitMessage: string
  readonly title: string
  readonly description: string
  /** Operator Personal Access Token or OAuth Bearer token (memory-only). */
  readonly token: string
  /** Map of repository-relative file paths to UTF-8 text contents. */
  readonly files: Readonly<Record<string, string>>
}

export interface OpenGitPullRequestResult {
  readonly provider: GitProviderKind
  readonly url: string
  readonly number: number
  readonly branch: string
  readonly filesCommitted: number
}

export interface GitProviderRequestOptions {
  readonly fetch?: typeof globalThis.fetch | undefined
  readonly timeoutMs?: number | undefined
}

export const GIT_PROVIDER_PRESETS: Readonly<
  Record<
    GitProviderKind,
    {
      readonly label: string
      readonly defaultApiBaseUrl: string
      readonly repoPlaceholder: string
    }
  >
> = {
  github: {
    label: 'GitHub / GitHub Enterprise',
    defaultApiBaseUrl: 'https://api.github.com',
    repoPlaceholder: 'org/e1-stacks',
  },
  gitlab: {
    label: 'GitLab / Self-Managed GitLab',
    defaultApiBaseUrl: 'https://gitlab.com/api/v4',
    repoPlaceholder: 'group/e1-stacks',
  },
  'azure-devops': {
    label: 'Azure DevOps Repos',
    defaultApiBaseUrl: 'https://dev.azure.com/your-org',
    repoPlaceholder: 'project/e1-stacks',
  },
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function gitJsonFetch(
  url: string,
  init: {
    readonly method: 'GET' | 'POST' | 'PUT'
    readonly headers: Readonly<Record<string, string>>
    readonly body?: unknown
  },
  options: GitProviderRequestOptions,
): Promise<Record<string, unknown>> {
  const fetcher = options.fetch ?? globalThis.fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? GIT_TIMEOUT_MS)
  try {
    const response = await fetcher(url, {
      method: init.method,
      headers: init.headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: controller.signal,
    })
    const text = await response.text()
    if (!response.ok) {
      const snippet = text.trim().slice(0, 200)
      throw new Error(
        `Git provider returned HTTP ${response.status}: ${snippet || response.statusText}`,
      )
    }
    if (text.trim() === '') {
      return {}
    }
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) ? parsed : {}
  } catch (caught: unknown) {
    if (caught instanceof Error && caught.message.startsWith('Git provider returned HTTP')) {
      throw caught
    }
    const detail = caught instanceof Error ? caught.message : String(caught)
    throw new Error(`Could not reach Git provider: ${detail}`)
  } finally {
    clearTimeout(timer)
  }
}

function splitOwnerAndRepo(repository: string, label: string): readonly [string, string] {
  const clean = repository.trim().replace(/^\/+|\/+$/g, '')
  const parts = clean.split('/').filter((p) => p !== '')
  if (parts.length < 2) {
    throw new Error(`Enter ${label} in "owner/repo" format.`)
  }
  const repo = parts[parts.length - 1] ?? ''
  const owner = parts.slice(0, -1).join('/')
  return [owner, repo]
}

function encodeFilePath(relPath: string): string {
  return relPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
}

async function openGitHubPr(
  base: string,
  input: OpenGitPullRequestInput,
  sortedFiles: readonly (readonly [string, string])[],
  options: GitProviderRequestOptions,
): Promise<OpenGitPullRequestResult> {
  const [owner, repo] = splitOwnerAndRepo(input.repository, 'GitHub repository')
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${input.token.trim()}`,
    'Content-Type': 'application/json',
    'X-GitHub-Api-Version': '2022-11-28',
  }
  const repoPath = `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
  const refReply = await gitJsonFetch(
    `${repoPath}/git/ref/heads/${encodeURIComponent(input.baseBranch)}`,
    { method: 'GET', headers },
    options,
  )
  const refObj = isRecord(refReply.object) ? refReply.object : undefined
  const baseSha = typeof refObj?.sha === 'string' ? refObj.sha : ''
  if (baseSha === '') {
    throw new Error(`Could not resolve base branch "${input.baseBranch}" SHA on GitHub.`)
  }

  await gitJsonFetch(
    `${repoPath}/git/refs`,
    {
      method: 'POST',
      headers,
      body: { ref: `refs/heads/${input.headBranch}`, sha: baseSha },
    },
    options,
  )

  for (const [filePath, content] of sortedFiles) {
    await gitJsonFetch(
      `${repoPath}/contents/${encodeFilePath(filePath)}`,
      {
        method: 'PUT',
        headers,
        body: {
          message: input.commitMessage,
          content: utf8ToBase64(content),
          branch: input.headBranch,
        },
      },
      options,
    )
  }

  const pr = await gitJsonFetch(
    `${repoPath}/pulls`,
    {
      method: 'POST',
      headers,
      body: {
        title: input.title,
        body: input.description,
        head: input.headBranch,
        base: input.baseBranch,
      },
    },
    options,
  )
  const url = typeof pr.html_url === 'string' ? pr.html_url : ''
  const num = typeof pr.number === 'number' ? pr.number : 0
  return {
    provider: 'github',
    url,
    number: num,
    branch: input.headBranch,
    filesCommitted: sortedFiles.length,
  }
}

async function openGitLabMr(
  base: string,
  input: OpenGitPullRequestInput,
  sortedFiles: readonly (readonly [string, string])[],
  options: GitProviderRequestOptions,
): Promise<OpenGitPullRequestResult> {
  const projectId = encodeURIComponent(input.repository.trim().replace(/^\/+|\/+$/g, ''))
  if (projectId === '') {
    throw new Error('Enter a GitLab project path (e.g. "group/e1-stacks").')
  }
  const headers = {
    'PRIVATE-TOKEN': input.token.trim(),
    'Content-Type': 'application/json',
  }
  const projectUrl = `${base}/projects/${projectId}`
  await gitJsonFetch(
    `${projectUrl}/repository/commits`,
    {
      method: 'POST',
      headers,
      body: {
        branch: input.headBranch,
        start_branch: input.baseBranch,
        commit_message: input.commitMessage,
        actions: sortedFiles.map(([filePath, content]) => ({
          action: 'create',
          file_path: filePath,
          content,
        })),
      },
    },
    options,
  )
  const mr = await gitJsonFetch(
    `${projectUrl}/merge_requests`,
    {
      method: 'POST',
      headers,
      body: {
        source_branch: input.headBranch,
        target_branch: input.baseBranch,
        title: input.title,
        description: input.description,
      },
    },
    options,
  )
  const url = typeof mr.web_url === 'string' ? mr.web_url : ''
  const num = typeof mr.iid === 'number' ? mr.iid : 0
  return {
    provider: 'gitlab',
    url,
    number: num,
    branch: input.headBranch,
    filesCommitted: sortedFiles.length,
  }
}

async function openAzureDevOpsPr(
  base: string,
  input: OpenGitPullRequestInput,
  sortedFiles: readonly (readonly [string, string])[],
  options: GitProviderRequestOptions,
): Promise<OpenGitPullRequestResult> {
  const [project, repo] = splitOwnerAndRepo(input.repository, 'Azure DevOps project/repo')
  const basicAuth = utf8ToBase64(`:${input.token.trim()}`)
  const headers = {
    Authorization: `Basic ${basicAuth}`,
    'Content-Type': 'application/json',
  }
  const repoUrl = `${base}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repo)}`
  const refs = await gitJsonFetch(
    `${repoUrl}/refs?filter=${encodeURIComponent(`heads/${input.baseBranch}`)}&api-version=7.1`,
    { method: 'GET', headers },
    options,
  )
  const refList = Array.isArray(refs.value) ? refs.value : []
  const firstRef = isRecord(refList[0]) ? refList[0] : undefined
  const baseObjectId = typeof firstRef?.objectId === 'string' ? firstRef.objectId : ''
  if (baseObjectId === '') {
    throw new Error(`Could not resolve base branch "${input.baseBranch}" on Azure DevOps.`)
  }

  await gitJsonFetch(
    `${repoUrl}/pushes?api-version=7.1`,
    {
      method: 'POST',
      headers,
      body: {
        refUpdates: [
          {
            name: `refs/heads/${input.headBranch}`,
            oldObjectId: baseObjectId,
          },
        ],
        commits: [
          {
            comment: input.commitMessage,
            changes: sortedFiles.map(([filePath, content]) => ({
              changeType: 'add',
              item: { path: filePath.startsWith('/') ? filePath : `/${filePath}` },
              newContent: { content, contentType: 'rawtext' },
            })),
          },
        ],
      },
    },
    options,
  )

  const pr = await gitJsonFetch(
    `${repoUrl}/pullrequests?api-version=7.1`,
    {
      method: 'POST',
      headers,
      body: {
        sourceRefName: `refs/heads/${input.headBranch}`,
        targetRefName: `refs/heads/${input.baseBranch}`,
        title: input.title,
        description: input.description,
      },
    },
    options,
  )
  const prId = typeof pr.pullRequestId === 'number' ? pr.pullRequestId : 0
  const url =
    typeof pr.url === 'string'
      ? pr.url
      : `${base}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}/pullrequest/${prId}`
  return {
    provider: 'azure-devops',
    url,
    number: prId,
    branch: input.headBranch,
    filesCommitted: sortedFiles.length,
  }
}

/**
 * Pushes a canonical Stack Git bundle onto a new branch and opens a Pull Request / Merge Request
 * against GitHub, GitLab, or Azure DevOps over HTTPS.
 */
export async function openGitPullRequest(
  input: OpenGitPullRequestInput,
  options: GitProviderRequestOptions = {},
): Promise<OpenGitPullRequestResult> {
  if (input.token.trim() === '') {
    throw new Error('Enter a Git Personal Access Token before opening a Pull Request.')
  }
  if (input.baseBranch.trim() === '' || input.headBranch.trim() === '') {
    throw new Error('Both base branch and target PR branch names are required.')
  }
  const sortedFiles = Object.entries(input.files).sort(([a], [b]) => a.localeCompare(b))
  if (sortedFiles.length === 0) {
    throw new Error('No files were provided for the Pull Request commit.')
  }
  const rawBase = input.apiBaseUrl?.trim() || GIT_PROVIDER_PRESETS[input.provider].defaultApiBaseUrl
  const base = parseAisEndpoint(rawBase)
  if (input.provider === 'github') {
    return openGitHubPr(base, input, sortedFiles, options)
  }
  if (input.provider === 'gitlab') {
    return openGitLabMr(base, input, sortedFiles, options)
  }
  return openAzureDevOpsPr(base, input, sortedFiles, options)
}
