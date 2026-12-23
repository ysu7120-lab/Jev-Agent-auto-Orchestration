// The server half of a WebSocket, text messages only — all `codex --remote` needs, without a dependency.
import { createHash } from 'node:crypto'

export function acceptWebSocket(req, socket, onMessage, onClose) {
  const key = req.headers['sec-websocket-key']
  if (!key) return null
  const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)

  const frame = (opcode, payload) => {
    const n = payload.length
    let head
    if (n < 126) head = Buffer.from([0x80 | opcode, n])
    else if (n < 65536) {
      head = Buffer.alloc(4)
      head.writeUInt8(0x80 | opcode, 0)
      head.writeUInt8(126, 1)
      head.writeUInt16BE(n, 2)
    } else {
      head = Buffer.alloc(10)
      head.writeUInt8(0x80 | opcode, 0)
      head.writeUInt8(127, 1)
      head.writeBigUInt64BE(BigInt(n), 2)
    }
    if (!socket.destroyed) socket.write(Buffer.concat([head, payload]))
  }

  let buffer = Buffer.alloc(0)
  let parts = []
  const read = (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    for (;;) {
      if (buffer.length < 2) return
      const fin = (buffer[0] & 0x80) !== 0
      const opcode = buffer[0] & 0x0f
      const masked = (buffer[1] & 0x80) !== 0
      let length = buffer[1] & 0x7f
      let at = 2
      if (length === 126) {
        if (buffer.length < 4) return
        length = buffer.readUInt16BE(2)
        at = 4
      } else if (length === 127) {
        if (buffer.length < 10) return
        length = Number(buffer.readBigUInt64BE(2))
        at = 10
      }
      const mask = masked ? buffer.subarray(at, at + 4) : null
      if (masked) at += 4
      if (buffer.length < at + length) return
      const payload = Buffer.from(buffer.subarray(at, at + length))
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4]
      buffer = buffer.subarray(at + length)
      if (opcode === 8) return void (frame(8, payload.subarray(0, 2)), socket.end())
      if (opcode === 9) frame(10, payload)
      else if (opcode === 0 || opcode === 1 || opcode === 2) {
        parts.push(payload)
        if (fin) {
          const text = Buffer.concat(parts).toString('utf8')
          parts = []
          onMessage(text)
        }
      }
    }
  }
  socket.on('data', read)
  socket.on('error', () => socket.destroy())
  socket.on('close', onClose)
  return { send: (text) => frame(1, Buffer.from(text, 'utf8')), close: () => socket.end() }
}
