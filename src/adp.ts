import { projectFetch } from './account'
import { examples } from './preview'
import type { Project, Submission } from './projects'

export interface Collection {
  conversationId: string
  message: string
  supportedFileTypes: string[]
  maxFileCount: number
}

async function readJson<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new Error(data?.error || '项目服务不可用，请稍后重试。')
  return data
}

export async function collect() {
  const res = await projectFetch('/api/adp/collect', { method: 'POST' })
  return readJson<Collection>(res)
}

const path = (id: string) => '/api/projects/' + encodeURIComponent(id)

export async function listProjects(signal: AbortSignal) {
  if (examples) return examples
  return readJson<Project[]>(await projectFetch('/api/projects', { signal }))
}

interface ServerProject extends Project {
  resultText: string | null
  adpConversationId: string | null
}

export async function getProject(id: string, signal: AbortSignal): Promise<Project | null> {
  if (examples) return examples.find((row) => row.id === id) ?? null
  const res = await projectFetch(path(id), { signal })
  if (res.status === 404) return null
  const { resultText, adpConversationId, ...project } = await readJson<ServerProject>(res)
  return { ...project, draft: resultText ?? undefined, conversationId: adpConversationId ?? undefined }
}

export async function submitProject(id: string, submission?: Submission) {
  let body: FormData | undefined
  if (submission) {
    body = new FormData()
    for (const key of [
      'name',
      'bidder',
      'owner',
      'deadline',
      'notes',
      'conversationId',
      'requirements',
    ] as const)
      body.set(key, submission[key])
    body.set('file', submission.file)
  }
  return readJson(await projectFetch(path(id) + '/generate', { method: 'POST', body }))
}

export async function removeProject(id: string) {
  await readJson(await projectFetch(path(id), { method: 'DELETE' }))
}
