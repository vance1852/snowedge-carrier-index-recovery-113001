// 设备接入传输：桌面模型用回环 TCP 传送换行分隔 JSON，报文按十六进制分片，
// 分片边界没有消息含义（与 fixtures/wire.json 的既有约定一致）。
// 不连接真实索道，服务器只绑定回环地址。

import { createServer, connect } from 'node:net';
import { once } from 'node:events';

// 把一组事件编码为十六进制分片（每片最大 chunkBytes）。
export function encodeSessions(events, { sessions = 2, chunkBytes = 32, rnd = Math.random } = {}) {
  const lines = events.map(event => Buffer.from(JSON.stringify(event), 'utf8'));
  const buffers = Array.from({ length: sessions }, () => []);
  lines.forEach((line, i) => buffers[i % sessions].push(line));
  return buffers.map(list => {
    const stream = Buffer.concat(list.map(buf => Buffer.concat([buf, Buffer.from('\n')])));
    const chunks = [];
    let pos = 0;
    while (pos < stream.length) {
      const jitter = Math.max(8, Math.floor(chunkBytes * (0.5 + rnd())));
      const size = Math.min(jitter, stream.length - pos);
      chunks.push(stream.subarray(pos, pos + size).toString('hex'));
      pos += size;
    }
    return chunks;
  });
}

// 回环报文服务器：对每个连接依次推送一组分片并关闭。
export async function startRelayServer(encodedSessions, { port = 0 } = {}) {
  let index = 0;
  const server = createServer(socket => {
    const chunks = encodedSessions[index++ % encodedSessions.length];
    for (const chunk of chunks) socket.write(Buffer.from(chunk, 'hex'));
    socket.end();
  });
  server.listen({ host: '127.0.0.1', port });
  await once(server, 'listening');
  return server;
}

// 客户端：完整取回一条连接的字节并还原为事件数组（换行分隔 JSON）。
export async function fetchSession(port, host = '127.0.0.1') {
  const client = connect({ host, port });
  const chunks = [];
  for await (const buffer of client) chunks.push(buffer);
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return [];
  return text.split('\n').map(line => JSON.parse(line));
}
