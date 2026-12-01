import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function startServer() {
  const proc = spawn(process.execPath, ['src/webserver.mjs', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let buffer = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('操作台启动超时')), 5000);
    proc.stdout.on('data', chunk => {
      buffer += chunk;
      const m = buffer.match(/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
    proc.on('exit', code => reject(new Error(`操作台提前退出 ${code}`)));
  });
  return { proc, port };
}

async function api(port, path, options) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, options);
  return { status: res.status, body: await res.json() };
}

test('Web 操作台：静态页面、状态查询与动作 API 在回环地址可用', async () => {
  const { proc, port } = await startServer();
  try {
    const page = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /发运校核台/);

    const state = await api(port, '/api/state');
    assert.equal(state.status, 200);
    assert.ok(state.body.view.stations.top);
    assert.ok(state.body.truth.top.chair);

    const tick = await api(port, '/api/action', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'tick', args: { n: 1 } }),
    });
    assert.equal(tick.status, 200);
    assert.equal(tick.body.ok, true);

    const state2 = await api(port, '/api/state');
    assert.equal(state2.body.view.now, state.body.view.now + 1);
  } finally {
    proc.kill('SIGTERM');
    await once(proc, 'exit');
  }
});

test('Web 操作台：不可证发运返回 409 且原因可读', async () => {
  const { proc, port } = await startServer();
  try {
    // 先重启制造回退歧义，再要求发运，候选不唯一时必须被拒。
    await api(port, '/api/action', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'restart', args: { backstep: true } }),
    });
    const rejected = await api(port, '/api/action', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'ship', args: { station: 'bottom', load: 'web-box', slots: 1 } }),
    });
    assert.equal(rejected.status, 409);
    assert.equal(rejected.body.ok, false);
    assert.match(rejected.body.reason, /可证唯一空位|窗口/);
  } finally {
    proc.kill('SIGTERM');
    await once(proc, 'exit');
  }
});

test('Web 操作台：路径穿越被拒', async () => {
  const { proc, port } = await startServer();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/../package.json`);
    assert.notEqual(res.status, 200);
  } finally {
    proc.kill('SIGTERM');
    await once(proc, 'exit');
  }
});
