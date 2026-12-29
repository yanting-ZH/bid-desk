import type { Project } from './projects'

// Only scripts/build-demo.mjs defines this constant. A URL cannot switch modes.
declare const __BID_EXAMPLES__: Project[]
export const examples = typeof __BID_EXAMPLES__ === 'undefined' ? undefined : __BID_EXAMPLES__
export const preview = !!examples
export const walkthrough = examples?.find((row) => row.id === 'XM-2026-004')
