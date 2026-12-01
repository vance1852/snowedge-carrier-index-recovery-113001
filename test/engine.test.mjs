import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../src/engine.mjs';

const base = () => ({
  ring: ['A', 'B', 'C', 'D'],
  stationOffset: { top: 0, bottom: 2 },
  chairs: { A: 2, B: 3, C: 2, D: 2 },
});

function ev(kind, extra) {
  return { record: { device: 'top', kind, epoch: 1, step: 0, at: 0, ...extra } };
}

test('step 按局部步进差推进全部共同位移假设', () => {
  const engine = createEngine(base());
  engine.ingest(ev('step', { step: 1, at: 1 }));
  assert.deepEqual(engine.state.rotations, [1]);
  engine.ingest(ev('step', { step: 3, at: 3 }));
  assert.deepEqual(engine.state.rotations, [3]);
});

test('重启回退一个步进：位移假设同时含旧值与旧值-1', () => {
  const engine = createEngine(base());
  engine.ingest(ev('step', { step: 2, at: 2 }));
  engine.ingest({ record: { device: 'motor', kind: 'epoch', epoch: 2, backstep: true, at: 2 } });
  assert.equal(engine.state.epoch, 2);
  assert.deepEqual(engine.state.rotations, [1, 2]);
});

test('标签可复用：同椅号证据过滤假设，冲突时保留原始排位不清空', () => {
  const engine = createEngine({ ...base(), initialRotations: [0, 1] });
  const ok = engine.ingest(ev('tag', { carrier: 'B' }));
  assert.deepEqual(engine.state.rotations, [1]);
  assert.equal(ok.observation.current.chairs[0], 'B');
  const before = engine.state.rotations.slice();
  engine.ingest(ev('tag', { carrier: 'D' })); // 与唯一假设冲突
  assert.deepEqual(engine.state.rotations, before);
  const conflictObs = engine.state.observations.at(-1);
  assert.deepEqual(conflictObs.original.chairs, ['B']);
  assert.deepEqual(conflictObs.current.chairs, ['B']);
});

test('缺标签只报占用：多候选保留且原始排位快照可查', () => {
  const engine = createEngine({ ...base(), initialRotations: [0, 1] });
  const result = engine.ingest(ev('occupancy', { device: 'top', used: [] }));
  assert.deepEqual(result.observation.original.chairs, ['A', 'B']);
  assert.deepEqual(result.observation.current.chairs, ['A', 'B']);
  assert.deepEqual(result.observation.original.ringOrder, [0, 1]);
});

test('占用证据与在途状态矛盾时不清空假设，仅告警保留', () => {
  const engine = createEngine({ ...base(), initialRotations: [0, 1] });
  engine.shipAction({ stationId: 'top', load: 'box-z', slots: 2 }); // 占用 A（2 座）；B 为空
  engine.advanceClock(2); // 释放站窗，避免与设备窗口混淆
  // 声称实占 1 座：A 实占 2、B 实占 0，两个候选都对不上 -> 冲突保留
  engine.ingest(ev('occupancy', { used: [0], at: 5 }));
  assert.deepEqual(engine.state.rotations, [0, 1]);
  assert.ok(engine.state.log.some(line => /占用观察/.test(line.message)));
});

test('保守名额取候选最小保证空位，绝不承诺最大值', () => {
  const engine = createEngine({ ...base(), initialRotations: [0, 1] }); // top: A(2) 或 B(3)
  const q = engine.quota('top');
  assert.deepEqual(q.candidateChairs, ['A', 'B']);
  assert.equal(q.guaranteedFree, 2);
  assert.equal(q.provable, false);
  const rejected = engine.shipAction({ stationId: 'top', load: 'x', slots: 3 });
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /可证唯一空位/);
});

test('候选不唯一即不可发运，即使每个候选都有空位', () => {
  const engine = createEngine({ ...base(), initialRotations: [0, 1] });
  const rejected = engine.shipAction({ stationId: 'bottom', load: 'x', slots: 1 });
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /可证唯一空位/);
});

test('原点校核把共同位移锚定为唯一值后可发运', () => {
  const engine = createEngine({ ...base(), initialRotations: [0, 1] });
  engine.ingest({ record: { device: 'top', kind: 'home', epoch: 1, step: 0, rotation: 1, at: 1 } });
  assert.deepEqual(engine.candidates('top'), ['B']);
  const ship = engine.shipAction({ stationId: 'top', load: 'x', slots: 2 });
  assert.equal(ship.ok, true);
  assert.equal(ship.chair, 'B');
});

test('原点校核记录携带新代次时同步代次与局部步', () => {
  const engine = createEngine(base());
  engine.ingest({ record: { device: 'motor', kind: 'epoch', epoch: 3, backstep: false, at: 4 } });
  engine.ingest({ record: { device: 'bottom', kind: 'home', epoch: 3, step: 2, rotation: 5, at: 6 } });
  assert.equal(engine.state.epoch, 3);
  assert.equal(engine.state.step, 2);
  assert.deepEqual(engine.state.rotations, [5]);
});

test('预约只能依赖仍可兑现的空位：超时/已发/站点不符均拒绝', () => {
  const engine = createEngine(base());
  const order = engine.addOrder({ load: 'b', slots: 2, station: 'top', by: 5 });
  engine.advanceClock(6);
  assert.equal(engine.shipAction({
    stationId: 'top', orderId: order.order.id, load: 'b', slots: 2,
  }).ok, false);
  const o2 = engine.addOrder({ load: 'c', slots: 1, station: 'bottom' }).order;
  assert.equal(engine.shipAction({
    stationId: 'top', orderId: o2.id, load: 'c', slots: 1,
  }).ok, false);
});

test('已开始的交接：他椅卸货与缺载具证据都不能闭环，实际卸货才闭环', () => {
  const engine = createEngine(base());
  const ship = engine.shipAction({ stationId: 'top', load: 'box-1', slots: 1 });
  const id = ship.handoff.id;
  engine.ingest({ record: { kind: 'unload', carrier: 'B', load: 'box-other', at: 2 } });
  assert.equal(engine.state.handoffs[0].status, 'in-transit');
  engine.ingest({ record: { kind: 'unload', load: 'box-1', at: 3 } });
  assert.equal(engine.state.handoffs[0].status, 'in-transit');
  const result = engine.ingest({ record: { kind: 'unload', carrier: 'A', load: 'box-1', at: 4 } });
  assert.deepEqual(result.closed, [id]);
  assert.equal(engine.state.handoffs[0].status, 'delivered');
});

test('防幽灵卸货：不闭环的卸货证据不得释放任何在途占用', () => {
  const engine = createEngine(base());
  engine.shipAction({ stationId: 'top', load: 'box-1', slots: 1 });
  // 直接伪造一条载具正确但货物号不符的卸货：不闭环，占用必须保留。
  engine.ingest({ record: { kind: 'unload', carrier: 'A', load: 'box-ghost', at: 2 } });
  assert.deepEqual(engine.state.occupied.A.map(item => item.load), ['box-1']);
  assert.equal(engine.state.handoffs[0].status, 'in-transit');
  // 缺载具证据同样不得释放占用。
  engine.ingest({ record: { kind: 'unload', load: 'box-1', at: 3 } });
  assert.deepEqual(engine.state.occupied.A.map(item => item.load), ['box-1']);
});

test('超过一整圈未闭环的交接标迟到，迟到卸货仍可闭环', () => {
  const engine = createEngine(base());
  const ship = engine.shipAction({ stationId: 'top', load: 'late-box', slots: 1 });
  engine.advanceClock(5); // 环长 4，advanceClock 内部已执行迟到扫描
  assert.equal(engine.state.handoffs[0].status, 'late');
  engine.ingest({ record: { kind: 'unload', carrier: 'A', load: 'late-box', at: 6 } });
  assert.equal(engine.state.handoffs[0].status, 'delivered');
  assert.equal(engine.state.handoffs[0].late, true);
  assert.equal(ship.handoff.late, true);
});

test('观测占去站窗：窗口内同站其他动作被拒，超时释放', () => {
  const engine = createEngine(base());
  assert.equal(engine.scanAction('top').ok, true);
  assert.equal(engine.scanAction('top').ok, false);
  engine.advanceClock(1);
  assert.equal(engine.stationFree('top'), true);
});

test('乱序批次按 (时刻, 因果序) 重排：同刻 step 先于 tag 生效', () => {
  const engine = createEngine(base());
  engine.ingestBatch([
    { record: { device: 'top', kind: 'tag', epoch: 1, step: 1, carrier: 'B', at: 5 } },
    { record: { device: 'motor', kind: 'step', epoch: 1, step: 1, at: 5 } },
  ]);
  assert.deepEqual(engine.state.rotations, [1]);
  assert.deepEqual(engine.candidates('top'), ['B']);
});

test('旧代次记录只存档，不回退当前假设', () => {
  const engine = createEngine(base());
  engine.ingest({ record: { device: 'motor', kind: 'epoch', epoch: 2, backstep: false, at: 1 } });
  const result = engine.ingest(ev('tag', { epoch: 1, carrier: 'A', at: 2 }));
  assert.equal(result.observation.stale, true);
  assert.equal(engine.state.epoch, 2);
});
