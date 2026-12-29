import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const out = join(root, 'release')
mkdirSync(join(out, 'deploy'), { recursive: true })
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, windowsHide: true, stdio: 'inherit' })
const compose = readFileSync(join(root, 'compose.yaml'), 'utf8').replaceAll('\r\n', '\n')
const proxy = compose.match(/^    image: (caddy:[^\s]+@sha256:[a-f0-9]{64})$/m)?.[1]
const app = compose.match(/^    image: (bid-desk:[\w.-]+)$/m)?.[1]
if (!proxy || !app) throw new Error('请检查工作台和 Caddy 镜像配置。')
const localProxy = 'bid-desk-caddy:' + proxy.split('sha256:')[1].slice(0, 16)
run('docker', ['build', '--platform', 'linux/amd64', '-t', app, '.'])
run('docker', ['image', 'tag', proxy, localProxy])
for (const image of [app, localProxy]) {
  const platform = execFileSync('docker', ['image', 'inspect', image, '--format', '{{.Os}}/{{.Architecture}}'], { encoding: 'utf8' }).trim()
  if (platform !== 'linux/amd64') throw new Error('此包要求 Linux x86_64 镜像。')
}
run('docker', ['image', 'save', '-o', join(out, 'images.tar'), app, localProxy])
writeFileSync(join(out, 'compose.yaml'), compose.replace(proxy, localProxy).replace('    build: .\n', ''))
// Only explicitly listed public files may enter a release. Do not archive the directory.
const docs = ['deploy/Caddyfile', 'deploy/production.env.example', 'DEPLOY-CN.md']
for (const file of docs) copyFileSync(join(root, file), join(out, file))
async function checksum(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(join(out, file))) hash.update(chunk)
  return hash.digest('hex') + '  ' + file + '\n'
}
const files = ['images.tar', 'compose.yaml', ...docs]
writeFileSync(join(out, 'SHA256SUMS'), (await Promise.all(files.map(checksum))).join(''))
const archive = 'bid-desk-cn-linux-amd64.tar.gz'
run('tar', ['-czf', join(out, archive), '-C', out, ...files, 'SHA256SUMS'])
writeFileSync(join(out, archive + '.sha256'), await checksum(archive))
console.log('发布包已保存至 ' + join(out, archive))
