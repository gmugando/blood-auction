// Captures docs/screenshot.png from a running server (default http://127.0.0.1:8080/)
// using real headless Chrome/Edge with WebGPU enabled.
// Usage: node scripts/screenshot.mjs [url] [outPath]
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'

const url = process.argv[2] || 'http://127.0.0.1:8080/'
const outPath = resolve(process.argv[3] || 'docs/screenshot.png')

const candidates = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean)
const chrome = candidates.find(p => existsSync(p))
if (!chrome) throw new Error('Chrome or Edge not found (set CHROME_PATH)')

const sleep = ms => new Promise(r => setTimeout(r, ms))

const userDataDir = await mkdtemp(join(tmpdir(), 'blood-auction-shot-'))
const proc = spawn(chrome, [
  '--headless=new',
  '--remote-debugging-port=0',
  `--user-data-dir=${userDataDir}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--enable-unsafe-webgpu',
  '--hide-scrollbars',
  '--window-size=1120,1120',
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] })

let ws
try {
  const wsUrl = await new Promise((resolveP, rejectP) => {
    let stderr = ''
    const timer = setTimeout(() => rejectP(new Error('DevTools timeout:\n' + stderr)), 30000)
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString()
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (m) { clearTimeout(timer); resolveP(m[1]) }
    })
  })

  ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  let sessionId = null
  const pending = new Map()
  let nextId = 1
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result)
    }
  }
  const send = (method, params = {}) => new Promise((resolveP, rejectP) => {
    const id = nextId++
    pending.set(id, { resolve: resolveP, reject: rejectP })
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
  })

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  sessionId = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1120, height: 1100, deviceScaleFactor: 1.5, mobile: false })
  await send('Page.navigate', { url })

  for (let i = 0; i < 100; i++) {
    await sleep(200)
    const r = await send('Runtime.evaluate', {
      expression: `document.getElementById('status')?.textContent || ''`,
      returnByValue: true,
    })
    if (String(r.result?.value || '').startsWith('Blood / Wasm')) break
  }
  // Let simulated bidders place a couple of bids and the countdown tick so the shot looks live.
  await sleep(3500)
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
  await mkdir(dirname(outPath), { recursive: true })
  await writeFile(outPath, Buffer.from(shot.data, 'base64'))
  console.log(`Wrote ${outPath}`)
} finally {
  try { if (ws) ws.close() } catch {}
  try { proc.kill() } catch {}
  await rm(userDataDir, { recursive: true, force: true }).catch(() => {})
}
