// 桌面调度台：把模拟设备、校核引擎与回环传输编排在一起。
// 模拟器产生真值记录 -> 经回环 TCP 分片传输 -> 引擎只凭记录做校核。
// 两个世界严格隔离，引擎永远不读取模拟器真值。

import { createSimulator } from './simulator.mjs';
import { createEngine } from './engine.mjs';
import { encodeSessions, startRelayServer, fetchSession } from './transport.mjs';

export function createDesk(scenario, options = {}) {
  const sim = createSimulator(scenario);
  const engine = createEngine(scenario);
  const pending = [];   // 已产生、尚未经传输交给引擎的事件

  function push(events) {
    // 只转发交换约定内的设备记录；start/pause 等电机内部控制状态不进入校核引擎。
    const routable = new Set(['step', 'tag', 'occupancy', 'unload', 'epoch', 'home']);
    for (const event of events) {
      if (routable.has(event.record?.kind)) pending.push(event);
    }
  }

  return {
    sim,
    engine,

    // 电机 ----------------------------------------------------------------
    async startMotor() {
      sim.start();
      push(sim.drainEvents());
      await this.relay();
      return { ok: true };
    },
    async pauseMotor() {
      sim.pause();
      push(sim.drainEvents());
      await this.relay();
      return { ok: true };
    },
    async restartMotor(opts) {
      sim.restart(opts);
      push(sim.drainEvents());
      await this.relay();
      return { ok: true, epoch: sim.state.epoch };
    },
    async tick(n = 1) {
      for (let i = 0; i < n; i += 1) {
        const event = sim.tick();
        if (event) pending.push(event);
      }
      engine.advanceClock(n);
      await this.relay(); // step 记录及时入引擎，避免与后续扫描同刻乱序
      return { ok: true, now: sim.state.now };
    },

    // 运行员三动作：扫描下一吊椅 / 原点校核 / 可证空位发运 ------------------
    async scan(stationId, { relay = true, forceOcclude = false } = {}) {
      const gate = engine.scanAction(stationId);
      if (!gate.ok) return gate; // 窗口占用：不触发任何站端设备
      const result = sim.scan(stationId, { forceOcclude });
      push(result.events);
      if (relay) await this.relay();
      return { ok: true, stationId, ...result, quota: engine.quota(stationId) };
    },

    async home(stationId, { relay = true } = {}) {
      const gate = engine.homeAction(stationId);
      if (!gate.ok) return gate;
      const event = sim.home(stationId);
      pending.push(event);
      if (relay) await this.relay();
      return { ok: true, stationId, event, candidates: engine.candidates(stationId) };
    },
    async ship(params, { relay = true } = {}) {
      const result = engine.shipAction(params);
      if (!result.ok) return result;
      // 发运是站务动作，同步写入模拟真值，保证后续扫描占用一致。
      sim.load(result.chair, params.load, params.slots);
      if (relay) await this.relay();
      return result;
    },

    // 实际卸货（由模拟设备上报，含迟到情形）--------------------------------
    unload(chair, loadId) {
      const event = sim.unload(chair, loadId);
      pending.push(event);
      return event;
    },

    // 预约 -----------------------------------------------------------------
    addOrder: order => engine.addOrder(order),
    amendOrder: (id, patch) => engine.amendOrder(id, patch),
    cancelOrder: id => engine.cancelOrder(id),

    // 传输：把待发事件十六进制分片，经回环 TCP 重连取回后逐条入引擎 ----------
    async relay() {
      if (pending.length === 0) return { ingested: 0 };
      const encoded = encodeSessions(pending.splice(0, pending.length));
      const server = await startRelayServer(encoded);
      try {
        const port = server.address().port;
        const collected = [];
        for (let s = 0; s < encoded.length; s += 1) {
          const events = await fetchSession(port);
          collected.push(...events);
        }
        // 分片/重连不保证因果顺序，引擎入口按 (时刻, 种类) 重排后逐条校核。
        const ingested = engine.ingestBatch(collected);
        return { ingested: ingested.length, results: ingested };
      } finally {
        await new Promise(resolve => server.close(resolve));
      }
    },

    pendingCount: () => pending.length,
    view: () => engine.view(),
    truth: stationId => sim.truthAt(stationId),
  };
}
