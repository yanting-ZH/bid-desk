import test from 'node:test'
import assert from 'node:assert/strict'
import { deployment } from './deployment.mjs'

const domain = 'bid.example.com'
const config = {
  NODE_ENV: 'production',
  BID_DOMAIN: domain,
  ADP_PUBLIC_FILE_BASE_URL: 'https://' + domain,
  BID_DATA_DIR: '/data',
  BID_INVITE_HASHES: 'a'.repeat(64),
  BID_ICP_NUMBER: '沪ICP备12345678号-1',
  TENCENT_ADP_APP_KEY: 'test-only',
  TENCENT_ADP_CHANNEL: 'cloud',
  BID_ADP_MAINLAND_CONFIRMED: '1',
  OBJECT_STORAGE: 's3',
  S3_REGION: 'ap-shanghai',
  S3_BUCKET: 'test-1234567890',
  S3_ENDPOINT: 'https://cos.ap-shanghai.myqcloud.com',
  S3_ACCESS_KEY_ID: 'test-only',
  S3_SECRET_ACCESS_KEY: 'test-only',
}
test('mainland deployments reject incomplete registration, temporary public URLs and non-mainland storage', () => {
  const checked = deployment('/data', { ...config, BID_ALLOW_TEST_TUNNEL: '1' })
  assert.equal(checked.enableTestTunnel, false)
  assert.equal(checked.icp, config.BID_ICP_NUMBER)
  for (const invalid of [
    { BID_INVITE_HASHES: '' },
    { BID_INVITE_HASHES: 'plaintext' },
    { BID_ICP_NUMBER: '' },
    { BID_ICP_NUMBER: '<script>' },
    { TENCENT_ADP_APP_KEY: '' },
    { BID_ADP_MAINLAND_CONFIRMED: '0' },
    { TENCENT_ADP_CHANNEL: 'standalone' },
    { OBJECT_STORAGE: 'local-r2' },
    { S3_SECRET_ACCESS_KEY: '' },
    { S3_ENDPOINT: 'https://cos.ap-singapore.myqcloud.com', S3_REGION: 'ap-singapore' },
    { S3_ENDPOINT: 'https://cos.ap-hongkong.myqcloud.com', S3_REGION: 'ap-hongkong' },
    { BID_DOMAIN: 'example.lhr.life', ADP_PUBLIC_FILE_BASE_URL: 'https://example.lhr.life' },
    { ADP_PUBLIC_FILE_BASE_URL: 'https://wrong.example.com' },
    { BID_DOMAIN: '127.0.0.1', ADP_PUBLIC_FILE_BASE_URL: 'https://127.0.0.1' },
  ])
    assert.throws(() => deployment('/data', { ...config, ...invalid }))
})
test('development tunnel is disabled by default and only available in explicit synthetic tests', () => {
  const dev = { NODE_ENV: 'development', BID_INVITE_HASHES: 'a'.repeat(64) }
  assert.equal(deployment('.', dev).enableTestTunnel, false)
  assert.equal(deployment('.', { ...dev, BID_ALLOW_TEST_TUNNEL: '1' }).enableTestTunnel, true)
})
