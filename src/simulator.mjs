// 桌面模型的物理真值与模拟设备。绝不连接真实索道，所有行为由配置与种子驱动。
// 输出记录沿用 fixtures/records.json 的词汇：
//   step（重启后局部位置）、tag（站端实读）、occupancy（归属未必唯一的座位观察）、
//   unload（carrier + load），另加 epoch（重启代次）与 home（原点校核）。

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rnd() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 读取一份场景资料，填充缺省值。devices 可声明：
//   scanner: true（能读牌，可能被遮）/ false（只能报座位实占）
//   occluders: 遮挡概率 0..1；backstep：重启回退一个步进的概率
export function createSimulator(scenario) {
  const ring = scenario.ring.slice();
  const size = ring.length;
  const stationOffset = { ...scenario.stationOffset };
  const capacity = { ...scenario.chairs };
  const devices = {};
  for (const stationId of Object.keys(stationOffset)) {
    const cfg = scenario.devices?.[stationId] ?? {};
    devices[stationId] = {
      scanner: cfg.scanner !== false,
      occluders: cfg.occluders ?? 0,
      windowCost: { scan: 1, home: 2, ship: 1, ...(cfg.windowCost ?? {}) },
    };
  }
  const rnd = mulberry32(scenario.seed ?? 1);
  const backstepChance = scenario.backstep ?? 0.5;

  const state = {
    now: 0,
    rotation: 0,           // 真值整体位移（步进数，物理量，跨重启累计）
    active: false,
    epoch: 1,              // 重启代次
    step: 0,               // 当前代次内的局部位置
    backsteps: 0,
    occupancy: new Map(ring.map(chair => [chair, []])), // 每椅在运货物清单
    events: [],
    nextSeq: 1,
  };

  function emit(channel, record) {
    const event = {
      channel,
      session: record.device ?? 'motor',
      seq: state.nextSeq++,
      at: state.now,
      record: { ...record },
    };
    state.events.push(event);
    return event;
  }

  function chairAt(stationId) {
    const pos = ((stationOffset[stationId] + state.rotation) % size + size) % size;
    return ring[pos];
  }

  function usedSeats(chair) {
    return state.occupancy.get(chair).reduce((n, item) => n + item.slots, 0);
  }

  return {
    ring,
    stationOffset,
    devices,
    capacity: Object.freeze({ ...capacity }),
    state,

    // 电机控制 ---------------------------------------------------------------
    start() {
      if (state.active) return;
      state.active = true;
      emit('motor', { device: 'motor', kind: 'start', epoch: state.epoch, at: state.now });
    },

    // 推进一个时钟拍：电机运转时环前进一个步进并产生 step 记录。
    tick() {
      state.now += 1;
      if (!state.active) return null;
      state.rotation += 1;
      state.step += 1;
      return emit('events', {
        device: 'motor', kind: 'step', epoch: state.epoch, step: state.step, at: state.now,
      });
    },

    pause() {
      if (!state.active) return;
      state.active = false;
      emit('motor', { device: 'motor', kind: 'pause', epoch: state.epoch, at: state.now });
    },

    // 重启：局部位置归零并进入新代次；按概率回退一个步进（训练题设的典型故障）。
    restart({ backstep } = {}) {
      const willBack = backstep ?? (rnd() < backstepChance);
      if (state.active) this.pause();
      const old = { epoch: state.epoch, rotation: state.rotation };
      state.epoch += 1;
      state.step = 0;
      if (willBack) {
        state.rotation -= 1;
        state.backsteps += 1;
      }
      emit('motor', {
        device: 'motor', kind: 'epoch',
        epoch: state.epoch, backstep: willBack,
        prevEpoch: old.epoch, at: state.now,
      });
      return state.epoch;
    },

    // 站端设备 ---------------------------------------------------------------
    // 在某站扫描正对的下一吊椅：总是产出 occupancy；能读牌且未被遮时再产出 tag。
    // forceOcclude 供教学脚本复现“贴牌被遮”的确定情节。
    scan(stationId, { forceOcclude = false } = {}) {
      if (!(stationId in devices)) throw new Error(`未知站点 ${stationId}`);
      const chair = chairAt(stationId);
      const used = usedSeats(chair) === 0 ? [] :
        Array.from({ length: usedSeats(chair) }, (_, i) => i);
      const out = [
        emit('events', {
          device: stationId, kind: 'occupancy',
          epoch: state.epoch, step: state.step, used, at: state.now,
        }),
      ];
      const dev = devices[stationId];
      const blocked = forceOcclude || (dev.scanner && rnd() < dev.occluders);
      if (dev.scanner && !blocked) {
        out.push(emit('events', {
          device: stationId, kind: 'tag',
          epoch: state.epoch, step: state.step, carrier: chair,
          at: state.now, received: state.now + 1,
        }));
      }
      return { chair, blocked: !dev.scanner || blocked, events: out };
    },

    // 模拟原点校核：物理真值直接锚定，输出 home 记录（引擎侧只承认记录里的位移）。
    home(stationId) {
      const referenceRotation = state.rotation;
      return emit('events', {
        device: stationId, kind: 'home',
        epoch: state.epoch, step: state.step,
        rotation: referenceRotation, at: state.now,
      });
    },

    // 货物在途状态（真值）---------------------------------------------------
    load(chair, loadId, slots) {
      if (usedSeats(chair) + slots > capacity[chair]) {
        throw new Error(`${chair} 容量不足，无法装载 ${loadId}`);
      }
      state.occupancy.get(chair).push({ load: loadId, slots });
    },

    // 实际卸货：更新真值并产出 unload 记录（迟到的卸货同样由此进入证据流）。
    unload(chair, loadId) {
      const list = state.occupancy.get(chair);
      const idx = list.findIndex(item => item.load === loadId);
      if (idx < 0) throw new Error(`真值中 ${loadId} 不在 ${chair} 上`);
      const [item] = list.splice(idx, 1);
      return emit('events', {
        device: 'unload', kind: 'unload',
        carrier: chair, load: loadId, slots: item.slots,
        epoch: state.epoch, step: state.step, at: state.now,
      });
    },

    truthAt(stationId) {
      const chair = chairAt(stationId);
      return {
        chair,
        capacity: capacity[chair],
        used: usedSeats(chair),
        loads: state.occupancy.get(chair).map(item => item.load),
      };
    },

    drainEvents() {
      return state.events.splice(0, state.events.length);
    },
  };
}
