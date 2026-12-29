import type { Project } from '../src/projects'

type Cover = Pick<Project, 'name' | 'bidder' | 'owner' | 'deadline' | 'fileName' | 'completedAt'>
export function documentFilename(name: string): string
export function toWordBlob(project: Cover, markdown: string): Promise<Blob>
