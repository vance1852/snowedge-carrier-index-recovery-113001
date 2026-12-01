import test from 'node:test';
import assert from 'node:assert/strict';
import { createSimulator, mulberry32 } from '../src/simulator.mjs';
import { createDesk } from '../src/desk.mjs';
import { defaultScenario } from '../src/scenario.mjs';

function scenario() {
  return defaultScenario({ seed: 99, backstep: 1 });
}

test('模拟电机：运转产生 step，暂停停步，重启进新代次并回退一个步进', () => {
  const sim = createSimulator(scenario());
  sim.start();
  sim.tick();
  sim.tick();
  assert.equal(sim.state.rotation, 2);
  sim.pause();
  const rotationBefore = sim.state.rotation;
  sim.restart();
  assert.equal(sim.state.epoch, 2);
  assert.equal(sim.state.step, 0);
  assert.equal(sim.state.rotation, rotationBefore - 1);
  assert.equal(sim.state.backsteps, 1);
});

test('占用-only 站点的扫描只产生 occupancy，不产生 tag', () => {
  const sim = createSimulator(scenario());
  const result = sim.scan('bottom');
  assert.deepEqual(result.events.map(e => e.record.kind), ['occupancy']);
  assert.equal(result.blocked, true);
});

test('forceOcclude 确定复现贴牌被遮：仅有 occupancy', () => {
  const sim = createSimulator(scenario());
  const result = sim.scan('top', { forceOcclude: true });
  assert.deepEqual(result.events.map(e => e.record.kind), ['occupancy']);
  assert.equal(result.blocked, true);
});

test('正常读牌产生 tag 且 carrier 为真值正对吊椅', () => {
  const sim = createSimulator({ ...scenario(), devices: {
    ...scenario().devices, top: { ...scenario().devices.top, occluders: 0 } } });
  const result = sim.scan('top');
  const tag = result.events.find(e => e.record.kind === 'tag');
  assert.ok(tag);
  assert.equal(tag.record.carrier, sim.truthAt('top').chair);
});

test('装载受容量约束，实际卸货产出带 carrier 与 load 的 unload 记录', () => {
  const sim = createSimulator(scenario());
  sim.load('A', 'box-1', 2);
  assert.throws(() => sim.load('A', 'box-x', 1), /容量不足/);
  const event = sim.unload('A', 'box-1');
  assert.equal(event.record.kind, 'unload');
  assert.equal(event.record.carrier, 'A');
  assert.equal(event.record.load, 'box-1');
});

test('种子随机数可复现', () => {
  const a = mulberry32(7)();
  const b = mulberry32(7)();
  assert.equal(a, b);
});

test('调度台：窗口占用时不触发任何站端设备记录', async () => {
  const desk = createDesk(scenario());
  await desk.startMotor();
  const first = await desk.scan('top');
  assert.equal(first.ok, true);
  const pending = desk.pendingCount();
  const second = await desk.scan('top');
  assert.equal(second.ok, false);
  assert.equal(desk.pendingCount(), pending); // 被拒动作没有新增设备记录
});

test('调度台：模拟器真值与引擎候选隔离，引擎只能经回环记录收敛', async () => {
  const desk = createDesk(scenario());
  await desk.startMotor();
  await desk.pauseMotor();
  await desk.restartMotor();
  assert.deepEqual(desk.engine.state.rotations, [-1, 0]);
  const simChair = desk.truth('top').chair;
  assert.ok(['A', 'D'].includes(simChair));
  assert.deepEqual(desk.engine.candidates('top'), ['D', 'A']);
});
