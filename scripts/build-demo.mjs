import { createWriteStream } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { build } from 'vite'
import { demoProjects, demoDetail } from '../server/demo.mjs'
import { toWordStream } from '../shared/document.mjs'

// Only the public fixtures enter this build. No database, credentials or remote calls.
const samples = demoProjects.map(({ id }) => {
  const { resultText, errorMessage, ...row } = demoDetail(id)
  return { ...row, draft: resultText }
})
const outDir = 'dist-demo'
await build({
  configFile: false,
  envFile: false,
  publicDir: false,
  base: './',
  define: { __BID_EXAMPLES__: JSON.stringify(samples) },
  build: { outDir, emptyOutDir: true },
  plugins: [
    {
      name: 'public-demo',
      transformIndexHtml() {
        return [
          { tag: 'link', attrs: { rel: 'icon', href: './mark.svg', type: 'image/svg+xml' } },
          {
            tag: 'meta',
            attrs: {
              'http-equiv': 'Content-Security-Policy',
              content:
                "default-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; style-src 'self' 'unsafe-inline'",
            },
            injectTo: 'head-prepend',
          },
        ]
      },
    },
  ],
})
await mkdir(outDir + '/examples', { recursive: true })
await copyFile('docs/mark.svg', outDir + '/mark.svg')
for (const sample of samples.filter((row) => row.status === 'success')) {
  await pipeline(
    toWordStream(sample, sample.draft),
    createWriteStream(outDir + '/examples/' + sample.id + '.docx'),
  )
}
