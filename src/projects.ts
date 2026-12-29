export const labels = {
  draft: '草稿',
  ready: '待生成',
  running: '生成中',
  success: '成功',
  failed: '失败',
}
export interface Basics {
  name: string
  bidder: string
  deadline: string
  owner: string
  notes: string
}

export interface Submission extends Basics {
  file: File
  requirements: string
  conversationId: string
}

export interface Project extends Omit<Basics, 'notes'> {
  id: string
  status: keyof typeof labels
  fileName: string
  fileSize?: number
  fileType?: string
  updatedAt?: string
  errorCode?: string
  createdAt: string
  startedAt?: number
  completedAt?: number
  notes?: string
  conversationId?: string
  requirements?: string
  originalExcerpt?: string
  draft?: string
  failure?: string
}

export function formatSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB'
}

export function extension(file: File) {
  return file.name.match(/\.([^.]+)$/)?.[1].toLowerCase() || ''
}
