/**
 * tailnet-code / tailscale 绑定门禁回归：真实桌面地址 100.86.162.84。
 *
 * 本文件是**加性**测试：不动任何既有断言，只把"tailscale 地址一路走到 HTTPS 监听"的
 * 四个门禁用可复现的 Node 测试钉住。注释保持中文（仓库约定）。
 *
 * 运行：node --test test/remote-tailnet-bind.test.mjs（需先有 dist/）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { defaultRemoteSettings, normalizeRemoteSettings } from '../dist/remote/accessMode.js'
import { urlForMode } from '../dist/remote/urls.js'
import { isBindableAddress } from '../dist/remote/listener.js'
import {
  buildPairingPayload,
  normalisePairingHost,
  parsePairingPayload,
  serialisePairingPayload,
} from '../dist/remote/pairingPayload.js'
import { createRemoteService } from '../dist/remote/service.js'
import { RemoteStore } from '../dist/remote/store.js'
import { generatePairingCertificate } from '../dist/remote/pairingTls.js'

const TAIL_IP = '100.86.162.84'
const PORT = 45678
// 测试专用假令牌/指纹：只用于载荷 schema 校验，绝不出进程、不写盘。
const TOKEN = 'V4b2NzaGZmM0xaU1pYm5CV1dEeF9wQmFzZTY0dXJsMTIzNDU2Nzg'
const FP = 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99'

async function makeHome(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'dsh-tailnet-bind-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  return home
}

async function startFakeDsh(t) {
  const server = http.createServer((req, res) => {
    res.writeHead(303, { location: './', 'set-cookie': 'dsh-auth-deadbeef=session-value; Path=/; HttpOnly' })
    res.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(() => resolve())))
  return server.address().port
}

function fakeListener() {
  const calls = []
  const start = async (opts) => {
    calls.push(opts)
    return {
      address: opts.bindAddress,
      port: opts.port,
      close: async () => undefined,
      stats: () => ({ active: 0, total: 0, rejected: 0 }),
      lastError: null,
    }
  }
  return { start, calls }
}

function fakeGate() {
  return {
    exchange: () => ({ ok: false, setCookie: '', reason: 'unused' }),
    valid: () => false,
    fail: () => ({ limited: false, retryAfterSec: 0 }),
    setToken: () => undefined,
  }
}

test('TAIL-1 listener 绑定门禁接受真实 100.x 地址（含 100.64/10 两端）', () => {
  for (const address of [TAIL_IP, '100.64.0.0', '100.127.255.255']) {
    assert.equal(isBindableAddress(address), true, `${address} 必须是可绑定的单播地址`)
  }
  // listener 故意不放宽到"只允许 RFC1918/100.64/10"（见 listener.ts:347-348 注释），
  // 100.64/10 的边界门禁属于配对载荷校验（TAIL-2），不要把它们混成一条规则。
  assert.equal(isBindableAddress('127.0.0.1'), false)
  assert.equal(isBindableAddress('169.254.1.1'), false)
  assert.equal(isBindableAddress('0.0.0.0'), false)
})

test('TAIL-2 配对载荷接受 transport=tailscale + host=100.86.162.84，且拒绝 100.64/10 边界外地址', () => {
  const host = normalisePairingHost(TAIL_IP, 'tailscale')
  assert.deepEqual(host, { ok: true, value: TAIL_IP, reason: '' })
  for (const outside of ['100.63.255.255', '100.128.0.1']) {
    assert.equal(normalisePairingHost(outside, 'tailscale').ok, false, `${outside} 必须被 TAILSCALE_RE 拒绝`)
  }
  const payload = buildPairingPayload({
    instanceId: 'gwl-pc', transport: 'tailscale', host: TAIL_IP,
    port: PORT, token: TOKEN, tlsFingerprint: FP, announceRef: '',
  })
  assert.equal(payload.transport, 'tailscale')
  assert.equal(payload.host, TAIL_IP)
  const canonical = serialisePairingPayload(payload)
  assert.equal(canonical.includes(`"host":"${TAIL_IP}"`), true)
  assert.equal(parsePairingPayload(canonical).host, TAIL_IP)
})

test('TAIL-3 urlForMode(tailscale) 输出 https://100.86.162.84:<port>/', () => {
  const base = { ...defaultRemoteSettings(), tailscaleHost: TAIL_IP }
  const fromSettings = urlForMode('tailscale', { ...base, port: PORT }, { lanAddress: null, dshPort: 40596 })
  assert.equal(fromSettings.ok, true)
  assert.equal(fromSettings.url, `https://${TAIL_IP}:${PORT}/`)
  const followDsh = urlForMode('tailscale', { ...base, port: 0 }, { lanAddress: null, dshPort: 40596 })
  assert.equal(followDsh.url, `https://${TAIL_IP}:40596/`)
})

test('TAIL-4 设置归一化保存 100.86.162.84，start() 把它作为 bindAddress 交给 listener', async (t) => {
  const home = await makeHome(t)
  new RemoteStore({ homeDir: home }).writeCert(generatePairingCertificate())
  const dshPort = await startFakeDsh(t)
  const { start, calls } = fakeListener()
  const service = createRemoteService({
    homeDir: home,
    createGate: () => fakeGate(),
    startListener: start,
    webServer: { port: dshPort },
    connection: { authenticatedUrl: (base) => `${base}?token=launch` },
  })
  const saved = normalizeRemoteSettings(
    { mode: 'tailscale', tailscaleHost: TAIL_IP, port: PORT },
    defaultRemoteSettings(),
  )
  assert.equal(saved.tailscaleHost, TAIL_IP, 'normalizeRemoteSettings 不得改写合法 100.x 主机')
  await service.saveSettings(saved)
  const status = await service.start()
  assert.equal(status.running, true)
  assert.equal(status.lastError, null)
  assert.equal(status.boundAddress, TAIL_IP)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].bindAddress, TAIL_IP, 'tailscaleHost 必须原样成为 listener 的 bindAddress')
  assert.equal(isBindableAddress(calls[0].bindAddress), true, '交给 listener 的地址必须过它的门禁')
  assert.equal(calls[0].port, PORT)
  assert.ok(typeof calls[0].tls?.cert === 'string' && calls[0].tls.cert.length > 0, '必须带证书')
  assert.ok(typeof calls[0].tls?.key === 'string' && calls[0].tls.key.length > 0, '必须带私钥')
  await service.stop()
})
