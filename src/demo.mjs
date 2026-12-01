// 全流程脚本演示（可复现，不连接真实索道）。
// 运行：node src/demo.mjs

import { createDesk } from './desk.mjs';
import { defaultScenario } from './scenario.mjs';
import { readVerified, scenarioFromRecords } from './scenario.mjs';
import { createEngine } from './engine.mjs';

function line(title) {
  console.log(`\n── ${title} ${'─'.repeat(Math.max(4, 60 - title.length))}`);
}

async function main() {
  const scenario = defaultScenario();
  const desk = createDesk(scenario);
  desk.startMotor();

  line('1. 正常扫描：上站读到 A，下站只能报座位实占');
  await desk.scan('top');
  await desk.scan('bottom');
  console.log(JSON.stringify(desk.view().stations, null, 1));

  line('2. 登记预约并在可证唯一空位发运训练箱 box-1（2 座）');
  const order = desk.addOrder({ load: 'box-1', slots: 2, station: 'top', by: 20 });
  console.log(order.order);
  await desk.tick(1); // 等待上站收发窗口释放，环前进一个步进
  const ship = await desk.ship({ stationId: 'top', orderId: order.order.id, load: 'box-1', slots: 2 });
  console.log('发运结果:', ship.ok, '载具:', ship.chair, '交接:', ship.handoff.id);

  line('3. 环前进 1 拍后立即再操作上站：触发短暂收发窗口占用');
  const blocked = await desk.scan('top');
  console.log('窗口占用时的响应:', blocked.ok === false ? blocked : { ok: true, note: '窗口已释放，正常扫描' });

  line('4. 电机暂停后重启，回退一个步进：共同位移假设分裂为两个');
  await desk.pauseMotor();
  await desk.restartMotor();
  console.log('当前位移假设:', desk.engine.state.rotations);

  line('5. 重启后下站扫描：该站只能报座位实占，两候选均为空 -> 候选保留不收敛');
  await desk.tick(1);
  const occluded = await desk.scan('bottom');
  console.log('真值（仅模拟器知道）:', desk.truth('bottom').chair,
    '| 引擎候选:', desk.engine.candidates('bottom'),
    '| 记录种类:', occluded.events.map(e => e.record.kind));
  const obs = desk.engine.state.observations.at(-1);
  console.log('原始排位候选:', obs.original.chairs, '-> 当前候选:', obs.current.chairs,
    '| 环序间距:', obs.original.ringOrder);

  line('6. 保守承诺：候选不唯一时不得发运；容量不同也不得按最大值承诺');
  const q = desk.engine.quota('bottom');
  console.log('下站名额评估:', JSON.stringify({
    候选: q.candidateChairs, 保证空位: q.guaranteedFree, 可证唯一: q.provable,
  }));
  while (!desk.engine.stationFree('bottom')) await desk.tick(1);
  const ambiguous = await desk.ship({ stationId: 'bottom', load: 'box-2', slots: 1 });
  console.log('候选不唯一时发运被拒:', ambiguous.ok === false, '|', ambiguous.reason);
  while (!desk.engine.stationFree('top')) await desk.tick(1);
  const topQuota = desk.engine.quota('top');
  console.log('上站名额评估:', JSON.stringify({
    候选: topQuota.candidateChairs, 每椅空位: topQuota.perChair.map(p => `${p.chair}:${p.free}`),
    保证空位: topQuota.guaranteedFree,
  }));
  const overPromise = await desk.ship({ stationId: 'top', load: 'box-x', slots: 3 });
  console.log('按最大值发运 3 座被拒:', overPromise.ok === false, '|', overPromise.reason);

  line('7. 模拟原点校核：共同位移锚定，两站候选同时收敛为唯一椅');
  await desk.home('top');
  console.log('校核后上站候选:', desk.engine.candidates('top'),
    '| 下站候选:', desk.engine.candidates('bottom'));
  const safe = await desk.ship({ stationId: 'top', load: 'box-2', slots: 1 });
  console.log('收敛后按保证名额发运 1 座:', safe.ok === true, '载具:', safe.chair);

  line('8. 交接追踪：遮挡与别的椅子空位都不能闭环 box-1');
  const handoff = desk.engine.state.handoffs[0];
  console.log('交接状态:', handoff.status, '载具假设:', handoff.carrier);
  // 另一只椅子的空位卸货证据（货物号不同）
  desk.engine.ingest({ record: { device: 'unload', kind: 'unload', carrier: 'B', load: 'box-other', at: desk.view().now + 1 } });
  console.log('混入他椅卸货后交接仍为:', desk.engine.state.handoffs[0].status);
  // 缺载具的遮挡式卸货证据
  desk.engine.ingest({ record: { device: 'unload', kind: 'unload', load: 'box-1', at: desk.view().now + 2 } });
  console.log('缺载具证据后交接仍为:', desk.engine.state.handoffs[0].status);

  line('9. 实际卸货闭环（含迟到判定：推进超过一整圈）');
  for (let i = 0; i < scenario.ring.length + 1; i += 1) await desk.tick(1);
  const carrier = handoff.carrier;
  desk.unload(carrier, 'box-1');
  await desk.relay();
  const done = desk.engine.state.handoffs[0];
  console.log('最终交接:', { status: done.status, late: done.late, deliveredAt: done.deliveredAt });

  line('10. 更换发运计划：改期与撤销仍可办理，名额/待识别椅/交接去向可查');
  const o2 = desk.addOrder({ load: 'box-3', slots: 1, station: 'bottom', by: 30 });
  desk.amendOrder(o2.order.id, { by: 40, slots: 2 });
  const o3 = desk.addOrder({ load: 'box-4', slots: 1, station: 'top', by: 30 });
  desk.cancelOrder(o3.order.id);
  const view = desk.view();
  console.log('预约:', view.orders.map(o => `${o.id}:${o.load}:${o.status}`));
  console.log('交接去向:', view.handoffs.map(h => `${h.load}=${h.status}`));
  console.log('待识别椅号:', view.stations.top.candidates, view.stations.bottom.candidates);
  console.log('可发名额:', { top: view.stations.top.quota.guaranteedFree, bottom: view.stations.bottom.quota.guaranteedFree });

  line('11. 回放既有 fixtures/records.json：引擎只凭记录重建候选与交接');
  const records = await readVerified();
  const replayEngine = createEngine(scenarioFromRecords(records));
  for (const reserve of records.reserve ?? []) replayEngine.seedReserve(reserve);
  replayEngine.ingestBatch(records.events.map(record => ({ record })));
  const replayView = replayEngine.view();
  console.log('观测条数:', replayView.observations, '| 位移假设:', replayView.rotations);
  console.log('原始排位快照示例:', replayEngine.state.observations.map(o => ({
    kind: o.kind, station: o.stationId, original: o.original.chairs, current: o.current.chairs,
  })));
  console.log('在途交接:', replayView.handoffs.map(h => `${h.load}=${h.status}（证据 ${h.evidence} 条）`));
  console.log('日志尾部:', replayView.logTail);
}

main().catch(err => {
  console.error('演示失败:', err);
  process.exitCode = 1;
});
