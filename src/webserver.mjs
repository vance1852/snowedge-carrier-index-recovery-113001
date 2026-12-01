// 零依赖 Web 操作台：仅绑定回环地址，浏览器页面经 JSON API 驱动同一个桌面调度台。
// 运行：node src/webserver.mjs [port]

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize } from 'node:path';
import { createDesk } from './desk.mjs';
import { defaultScenario } from './scenario.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = join(here, '..', 'web');
const desk = createDesk(defaultScenario());
await desk.startMotor();

function sendJson(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(buf);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

// 动作白名单：浏览器只能调用这些调度台能力，参数在服务端校验。
async function dispatch(action) {
  const { type, args = {} } = action;
  switch (type) {
    case 'status':
      return { ok: true, view: desk.view(), truth: Object.fromEntries(
        desk.engine.stationIds.map(id => [id, desk.truth(id)])) };
    case 'tick':
      return desk.tick(Number(args.n ?? 1));
    case 'pause':
      return desk.pauseMotor();
    case 'restart':
      return desk.restartMotor(args.backstep == null ? {} : { backstep: !!args.backstep });
    case 'scan':
      return desk.scan(String(args.station), { forceOcclude: !!args.occlude });
    case 'home':
      return desk.home(String(args.station));
    case 'ship':
      return desk.ship({
        stationId: String(args.station), load: String(args.load),
        slots: Number(args.slots), orderId: args.orderId || undefined,
      });
    case 'unload':
      desk.unload(String(args.chair), String(args.load));
      return desk.relay();
    case 'order':
      return desk.addOrder({
        station: String(args.station), load: String(args.load),
        slots: Number(args.slots), by: args.by == null || args.by === '' ? null : Number(args.by),
      });
    case 'amend': {
      const patch = {};
      for (const key of ['load', 'slots', 'station', 'by']) {
        if (args[key] !== undefined) {
          patch[key] = key === 'slots' || key === 'by' ? Number(args[key]) : args[key];
        }
      }
      return desk.amendOrder(String(args.orderId), patch);
    }
    case 'cancel':
      return desk.cancelOrder(String(args.orderId));
    default:
      return { ok: false, reason: `未知动作 ${type}` };
  }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/api/state') {
      return sendJson(res, 200, await dispatch({ type: 'status' }));
    }
    if (req.method === 'POST' && req.url === '/api/action') {
      const body = await readBody(req);
      const result = await dispatch(body);
      return sendJson(res, result.ok === false ? 409 : 200, result);
    }
    if (req.method === 'GET') {
      const path = req.url === '/' ? '/index.html' : req.url;
      const file = normalize(join(WEB_ROOT, path));
      if (!file.startsWith(WEB_ROOT)) {
        res.writeHead(403);
        return res.end('forbidden');
      }
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[file.slice(file.lastIndexOf('.'))] ?? 'text/plain' });
      return res.end(data);
    }
    res.writeHead(404);
    res.end('not found');
  } catch (err) {
    sendJson(res, 400, { ok: false, reason: err.message });
  }
});

const port = Number(process.argv[2] ?? 8080);
server.listen({ host: '127.0.0.1', port }, () => {
  console.log(`桌面操作台（仅回环，不连接真实索道）: http://127.0.0.1:${server.address().port}/`);
});

export { server, dispatch };
