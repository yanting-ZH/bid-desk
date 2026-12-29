import { createHash } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { uuid, fileTypes } from './schema.mjs'

export function objectKey(id, type) {
  if (!uuid.test(id) || !fileTypes.includes(type)) throw new Error('无效的文件标识。')
  return 'projects/' + id + '/tender-file.' + type
}

// Local development uses Cloudflare's persistent R2 emulator. The worker itself serves no objects.
function localBucket(databasePath) {
  let runtime, bucket
  async function connect() {
    const { Miniflare } = await import('miniflare')
    runtime = new Miniflare({
      host: '127.0.0.1',
      port: 0,
      modules: true,
      script: 'export default {fetch() {return new Response(null, {status:404})}}',
      r2Buckets: ['TENDERS'],
      r2Persist: databasePath === ':memory:' ? false : resolve(dirname(databasePath), 'r2'),
    })
    return runtime.getR2Bucket('TENDERS')
  }
  function getBucket() {
    return (bucket ??= connect())
  }
  return {
    id: 'local-r2',
    async put(key, bytes) {
      const result = await (await getBucket()).put(key, bytes, { onlyIf: { etagDoesNotMatch: '*' } })
      return !!result
    },
    async get(key) {
      const object = await (await getBucket()).get(key)
      if (!object) throw new Error('找不到已上传的招标文件。')
      return Readable.fromWeb(object.body)
    },
    async delete(key) {
      await (await getBucket()).delete(key)
    },
    async close() {
      await runtime?.dispose()
    },
  }
}

function s3Bucket(env) {
  const {
    S3_BUCKET: Bucket,
    S3_ENDPOINT: endpoint,
    S3_ACCESS_KEY_ID: accessKeyId,
    S3_SECRET_ACCESS_KEY: secretAccessKey,
  } = env
  const region = env.S3_REGION || 'auto'
  if (!Bucket || !accessKeyId || !secretAccessKey)
    throw new Error('缺少 S3 存储桶或访问凭证，请检查服务端配置。')
  if (endpoint) {
    const url = new URL(endpoint)
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
    )
      throw new Error('对象存储端点必须使用 HTTPS 或本机回环地址。')
  }
  let client
  async function send(command, params) {
    const sdk = await import('@aws-sdk/client-s3')
    client ??= new sdk.S3Client({
      region,
      endpoint: endpoint || undefined,
      forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
      credentials: { accessKeyId, secretAccessKey, sessionToken: env.S3_SESSION_TOKEN || undefined },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      maxAttempts: 3,
    })
    const operation = new sdk[command]({ Bucket, ...params })
    if (command === 'PutObjectCommand' && endpoint === 'https://cos.' + region + '.myqcloud.com') {
      operation.middlewareStack.add(
        (next) => (args) => {
          args.request.headers['x-cos-forbid-overwrite'] = 'true'
          return next(args)
        },
        { step: 'build', name: 'cosPreventOverwrite' },
      )
    }
    return client.send(operation)
  }
  return {
    id:
      's3-' +
      createHash('sha256')
        .update(JSON.stringify([endpoint || 'aws', region, Bucket]))
        .digest('hex'),
    async put(Key, Body) {
      try {
        await send('PutObjectCommand', { Key, Body, IfNoneMatch: '*' })
        return true
      } catch (error) {
        if (error.$metadata?.httpStatusCode === 412 || error.name === 'FileAlreadyExists') return false
        throw error
      }
    },
    async get(Key) {
      return (await send('GetObjectCommand', { Key })).Body
    },
    async delete(Key) {
      await send('DeleteObjectCommand', { Key })
    },
    async close() {
      client?.destroy()
    },
  }
}

export function objectStores(databasePath, env = process.env) {
  const local = localBucket(databasePath)
  const driver = env.OBJECT_STORAGE || 'local-r2'
  if (!['local-r2', 's3'].includes(driver)) throw new Error('未知的对象存储类型。')
  const current = driver === 's3' ? s3Bucket(env) : local
  return {
    current,
    forRecord(record) {
      if (record.storage_id === local.id) return local
      if (record.storage_id === current.id) return current
      throw new Error('项目对应的存储桶未配置。')
    },
    async close() {
      await local.close()
      if (current !== local) await current.close()
    },
  }
}
