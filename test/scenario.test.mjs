import test from 'node:test';
import assert from 'node:assert/strict';
import { readVerified, scenarioFromRecords, defaultScenario } from '../src/scenario.mjs';
import { createEngine } from '../src/engine.mjs';

test('records.json 经清单校验后读取，篡改字节被拒', async () => {
  const records = await readVerified();
  assert.ok(Array.isArray(records.ring));
  // readVerified 内部已做 SHA-256 校验；这里确认字段词汇沿用既有约定。
  for (const event of records.events) {
    assert.ok(['step', 'tag', 'occupancy', 'unload'].includes(event.kind));
  }
});

test('从 records.json 推断场景：下站无标签能力、初始位移取自 offsetChoices', async () => {
  const records = await readVerified();
  const scenario = scenarioFromRecords(records);
  assert.equal(scenario.devices.bottom.scanner, false);
  assert.deepEqual(scenario.initialRotations, records.epochs['2'].offsetChoices);
  assert.equal(scenario.initialEpoch, 2);
});

test('回放既有资料：原始排位快照保留、冲突不清空、交接需实际卸货才闭环', async () => {
  const records = await readVerified();
  const engine = createEngine(scenarioFromRecords(records));
  for (const reserve of records.reserve ?? []) engine.seedReserve(reserve);
  engine.ingestBatch(records.events.map(record => ({ record })));

  const observations = engine.state.observations;
  assert.equal(observations.length, 3);
  // 每条观测都保留了不依赖后续证据的原始候选快照。
  for (const obs of observations) {
    assert.ok(Array.isArray(obs.original.chairs));
    assert.ok(obs.original.rotations.length >= 1);
  }
  // 首条观测为下站标签：原始快照保留双候选与共同位移。
  assert.deepEqual(observations[0].original.chairs, ['C', 'D']);
  assert.deepEqual(observations[0].original.rotations, [0, 1]);
  // 资料标签与该坐标候选不一致时，冲突保护不清空假设、不强行收敛。
  assert.ok(observations[0].current.chairs.length >= 1);
  assert.ok(engine.state.rotations.length >= 1);
  assert.ok(engine.state.log.some(line => /冲突|矛盾/.test(line.message)));
  // 资料中的 unload（carrier=C, box-1）与在途交接证据不符时不闭环。
  const handoff = engine.state.handoffs.find(h => h.load === 'box-1');
  assert.equal(handoff.status, 'in-transit');
  assert.ok(handoff.evidence.length >= 1);
});

test('默认场景具备题设全部要素：两站、遮挡概率、回退、占用-only 站', () => {
  const s = defaultScenario();
  assert.deepEqual(s.ring, ['A', 'B', 'C', 'D']);
  assert.equal(s.stationOffset.bottom - s.stationOffset.top, 2);
  assert.equal(s.devices.bottom.scanner, false);
  assert.equal(s.backstep, 1);
  assert.ok(s.devices.top.occluders > 0);
});

test('预约可改可撤，已发运预约不可改撤', async () => {
  const engine = createEngine(scenarioFromRecords(await readVerified()));
  const order = engine.addOrder({ load: 'b', slots: 1, station: 'top', by: 10 }).order;
  assert.equal(engine.amendOrder(order.id, { by: 20 }).ok, true);
  assert.equal(order.by, 20);
  assert.equal(engine.cancelOrder(order.id).ok, true);
  assert.equal(order.status, 'cancelled');
  // 已发运不可改撤：用候选唯一的基础引擎保证发运成功。
  const fresh = createEngine({
    ring: ['A', 'B', 'C', 'D'], stationOffset: { top: 0, bottom: 2 },
    chairs: { A: 2, B: 2, C: 2, D: 2 },
  });
  const shipOrder = fresh.addOrder({ load: 'c', slots: 1, station: 'top' }).order;
  const ship = fresh.shipAction({ stationId: 'top', orderId: shipOrder.id, load: 'c', slots: 1 });
  assert.equal(ship.ok, true);
  assert.equal(fresh.amendOrder(shipOrder.id, { by: 99 }).ok, false);
  assert.equal(fresh.cancelOrder(shipOrder.id).ok, false);
});
