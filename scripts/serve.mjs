// Minimal zero-dependency static file server for web/ (Blood ui.web + surface.wasm).
// Usage: node scripts/serve.mjs [--port 8080] [--host 127.0.0.1]
import http from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('../web', import.meta.url)))

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.wgsl': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
}

export function createStaticServer(root = ROOT) {
  const base = resolve(root)
  return http.createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Method Not Allowed')
        return
      }
      const url = new URL(req.url || '/', 'http://localhost')
      const pathname = decodeURIComponent(url.pathname)
      let rel = normalize(pathname).replace(/^([/\\])+/, '')
      if (rel === '' || rel.endsWith(sep)) rel = join(rel, 'index.html')
      const full = resolve(base, rel)
      if (full !== base && !full.startsWith(base + sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Forbidden')
        return
      }
      const st = await stat(full).catch(() => null)
      if (!st || !st.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Not Found')
        return
      }
      const body = await readFile(full)
      res.writeHead(200, {
        'Content-Type': MIME[extname(full).toLowerCase()] || 'application/octet-stream',
        'Content-Length': body.byteLength,
        'Cache-Control': 'no-store',
      })
      if (req.method === 'HEAD') res.end()
      else res.end(body)
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(`Internal Server Error: ${err && err.message ? err.message : err}`)
    }
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const argVal = (flag, fallback) => {
    const i = args.indexOf(flag)
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback
  }
  const port = Number(argVal('--port', process.env.PORT || '8080'))
  const host = argVal('--host', process.env.HOST || '127.0.0.1')
  const server = createStaticServer()
  server.listen(port, host, () => {
    console.log(`Red Auction serving ${ROOT}`)
    console.log(`Open http://${host}:${port}/ in a browser`)
  })
}
