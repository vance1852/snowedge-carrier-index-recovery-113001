import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { encodeSessions, startRelayServer, fetchSession } from '../src/transport.mjs';
import { createDesk } from '../src/desk.mjs';
import { defaultScenario } from '../src/scenario.mjs';

test('十六进制分片可经回环 TCP 重连原样还原，分片边界无消息含义', async () => {
  const events = [
    { channel: 'events', session: 'top', seq: 1, record: { kind: 'step', at: 1 } },
    { channel: 'events', session: 'bottom', seq: 2, record: { kind: 'tag', carrier: 'C', at: 2 } },
    { channel: 'events', session: 'top', seq: 3, record: { kind: 'unload', carrier: 'C', load: 'b', at: 3 } },
  ];
  const encoded = encodeSessions(events, { sessions: 2, chunkBytes: 12, rnd: () => 0.5 });
  const server = await startRelayServer(encoded);
  try {
    const port = server.address().port;
    const restored = [];
    for (let i = 0; i < encoded.length; i += 1) restored.push(...await fetchSession(port));
    // 事件按会话分流重连取回，顺序与原流不同；引擎入口负责按因果序重排。
    assert.deepEqual(restored.map(e => e.seq).sort((a, b) => a - b), [1, 2, 3]);
    assert.ok(encoded.every(session => session.length > 1)); // 确实被切碎
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('回环服务器只接受回环地址连接', async () => {
  const server = await startRelayServer([[]]);
  try {
    assert.equal(server.address().address, '127.0.0.1');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('空会话取回空数组', async () => {
  const server = await startRelayServer([[]]);
  try {
    assert.deepEqual(await fetchSession(server.address().port), []);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('端到端：桌面调度台经回环传输完成 扫描->发运->卸货 闭环', async () => {
  const desk = createDesk(defaultScenario());
  await desk.startMotor();
  const scan = await desk.scan('top');
  assert.equal(scan.ok, true);
  await desk.tick(1);
  const ship = await desk.ship({ stationId: 'top', load: 'box-e2e', slots: 1 });
  assert.equal(ship.ok, true);
  assert.equal(desk.engine.state.handoffs[0].status, 'in-transit');
  for (let i = 0; i < 4; i += 1) await desk.tick(1);
  desk.unload(ship.chair, 'box-e2e');
  await desk.relay();
  assert.equal(desk.engine.state.handoffs[0].status, 'delivered');
});

test('传输层与既有 fixtures/wire.json 约定兼容（hex 分片 + 换行 JSON）', async () => {
  const sessions = [
    ['7b226b223a317d0a', '7b226b223a327d0a'],
  ];
  const relay = createServer(socket => {
    for (const chunk of sessions[0]) socket.write(Buffer.from(chunk, 'hex'));
    socket.end();
  });
  relay.listen({ host: '127.0.0.1', port: 0 });
  await once(relay, 'listening');
  try {
    const got = await fetchSession(relay.address().port);
    assert.deepEqual(got, [{ k: 1 }, { k: 2 }]);
  } finally {
    relay.close();
    await once(relay, 'close');
  }
});
