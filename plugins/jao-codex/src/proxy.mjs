// Loopback WebSocket server: one `codex app-server` child per TUI connection, with JAO in between.
import { spawn } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { threadStore } from './config.mjs'
import { createSession } from './session.mjs'
import { acceptWebSocket } from './ws.mjs'

export async function startProxy(config, { codex = 'codex', codexArgs = [] } = {}) {
  const token = randomBytes(24).toString('hex')
  const expected = Buffer.from(`Bearer ${token}`)
  const children = new Set()
  const store = threadStore()
  const log = (event, data) => {
    if (!config.logFile) return
    try {
      appendFileSync(config.logFile, `${JSON.stringify({ ts: new Date().toISOString(), event, ...data })}\n`)
    } catch {
      // a log that cannot be written must not stop the session
    }
  }

  const server = createServer((req, res) => res.writeHead(426).end())
  server.on('upgrade', (req, socket) => {
    // Loopback is reachable by every local process: the token is what lets only our TUI drive Codex.
    const given = Buffer.from(req.headers.authorization ?? '')
    if (given.length !== expected.length || !timingSafeEqual(given, expected) || req.headers.origin) {
      log('rejected connection', {})
      return socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
    }
    const child = spawn(codex, ['app-server', ...codexArgs], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    children.add(child)
    let session
    let queue = Promise.resolve()
    const ws = acceptWebSocket(
      req,
      socket,
      (text) => {
        queue = queue
          .then(() => session.fromClient(JSON.parse(text)))
          .catch((error) => log('bad client message', { error: String(error) }))
      },
      () => {
        children.delete(child)
        child.stdin.end()
        setTimeout(() => child.kill(), 3000).unref()
      },
    )
    if (!ws) return socket.destroy()
    session = createSession({
      config,
      store,
      log,
      toServer: (message) => child.stdin.writable && child.stdin.write(`${JSON.stringify(message)}\n`),
      toClient: (message) => ws.send(JSON.stringify(message)),
    })
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      if (!line.trim()) return
      try {
        session.fromServer(JSON.parse(line))
      } catch (error) {
        log('bad server line', { error: String(error) })
      }
    })
    child.on('error', (error) => (log('app-server failed', { error: String(error) }), ws.close()))
    child.on('exit', () => ws.close())
    log('connected', {})
  })

  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  return {
    url: `ws://127.0.0.1:${server.address().port}`,
    token,
    close() {
      for (const child of children) child.kill()
      server.close()
      server.closeAllConnections()
    },
  }
}
