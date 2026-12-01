// 发运校核引擎：只吃设备记录，不直接接触真值。
// 核心原则：
//  1. 环序固定，身份歧义只来自重启代次间的共同位移（rotation 假设集合）。
//  2. 缺标签时保留全部与共同位移、环序、占用相容的候选，并留原始排位快照可查。
//  3. 可承诺名额按候选中的最小保证空位计算，绝不承诺到最大值。
//  4. 已开始的训练箱交接一路保留到实际卸货，单次遮挡或别的椅子的空位不能闭环。

import { candidatesAt, chairAt, chairIndex, normalize, ringDistance } from './ring.mjs';

export function createEngine(scenario) {
  const ring = scenario.ring.slice();
  const size = ring.length;
  const stationOffset = { ...scenario.stationOffset };
  const capacity = { ...scenario.chairs };
  const stationIds = Object.keys(stationOffset);
  const windowCost = {};
  for (const stationId of stationIds) {
    windowCost[stationId] = {
      scan: scenario.devices?.[stationId]?.windowCost?.scan ?? 1,
      home: scenario.devices?.[stationId]?.windowCost?.home ?? 2,
      ship: scenario.devices?.[stationId]?.windowCost?.ship ?? 1,
    };
  }
  const loopTicks = size; // 一整圈的拍数

  const state = {
    now: 0,
    epoch: scenario.initialEpoch ?? 1,
    step: scenario.initialStep ?? 0,
    // 共同位移假设：当前代次内每一步可能的真值 rotation（升序、去重）
    rotations: (scenario.initialRotations ?? [0]).slice(),
    // 按代次/局部步登记的原始观测，保留原始候选快照
    observations: [],
    log: [],
    busyUntil: Object.fromEntries(stationIds.map(id => [id, -Infinity])),
    timeline: [],       // 站窗占用记录
    occupied: Object.fromEntries(ring.map(chair => [chair, []])),
    orders: [],
    handoffs: [],
    nextOrder: 1,
    nextHandoff: 1,
  };

  function note(line) {
    state.log.push({ at: state.now, message: line });
  }

  // 原始排位：在不使用任何后续证据的情况下，仅凭当时假设集得到的候选。
  function snapshot(stationId, epoch, step, rotations) {
    const chairs = candidatesAt(ring, stationOffset, stationId, rotations);
    return {
      stationId, epoch, step,
      rotations: rotations.slice(),
      chairs,
      ringOrder: chairs.map(chair => ringDistance(ring, chairs[0], chair)),
    };
  }

  function currentStepRotations() {
    return state.rotations.slice();
  }

  // 用一条带椅号的证据过滤共同位移假设；标签可复用，椅号必须属本环。
  function filterByCarrier(rotations, stationId, carrier) {
    if (!ring.includes(carrier)) return [];
    const expectedIndex = chairIndex(ring, carrier);
    return rotations.filter(rotation =>
      normalize(stationOffset[stationId] + rotation, size) === expectedIndex);
  }

  // 用占用观察过滤：候选椅的已占座位数必须与实占一致。
  function filterByOccupancy(rotations, stationId, usedCount) {
    return rotations.filter(rotation => {
      const chair = chairAt(ring, stationOffset, stationId, rotation);
      const used = state.occupied[chair].reduce((n, item) => n + item.slots, 0);
      return used === usedCount;
    });
  }

  function candidates(stationId, rotations = state.rotations) {
    return candidatesAt(ring, stationOffset, stationId, rotations);
  }

  // 保守可发名额：所有候选椅都能保证的空位数；候选不确定时按最小者计，绝不取最大值。
  function quota(stationId) {
    const chairs = candidates(stationId);
    const perChair = chairs.map(chair => ({
      chair,
      free: capacity[chair] - state.occupied[chair].reduce((n, item) => n + item.slots, 0),
    }));
    const guaranteed = perChair.reduce((m, item) => Math.min(m, item.free), Infinity);
    return {
      stationId,
      at: state.now,
      candidateChairs: chairs,
      perChair,
      guaranteedFree: Number.isFinite(guaranteed) ? guaranteed : 0,
      provable: chairs.length === 1 && guaranteed > 0,
    };
  }

  function stationFree(stationId) {
    return state.now >= state.busyUntil[stationId];
  }

  function occupyWindow(stationId, kind) {
    const cost = windowCost[stationId][kind];
    state.busyUntil[stationId] = state.now + cost;
    state.timeline.push({
      stationId, kind, from: state.now, until: state.now + cost, at: state.now,
    });
  }

  function ensureFree(stationId) {
    if (!stationFree(stationId)) {
      const wait = state.busyUntil[stationId] - state.now;
      return { ok: false, reason: `站点 ${stationId} 收发窗口占用中，还需 ${wait} 拍` };
    }
    return { ok: true };
  }

  // 设备记录入口。乱序到达时按 (时刻, 因果序) 重排：
  // step/epoch 先建立位置，同刻的身份标签优先于占用观察，最后 unload。
  const KIND_ORDER = { epoch: 0, step: 1, home: 2, tag: 3, occupancy: 4, unload: 5 };

  function ingest(event) {
    const r = event.record ?? event;
    if (typeof r.at === 'number') state.now = Math.max(state.now, r.at);

    if (r.kind === 'step') {
      // step 是重启后局部位置：按代次内的步进差推进共同位移（含跨代次的首条 step）。
      if (r.epoch !== state.epoch) {
        state.epoch = r.epoch;
        state.step = 0;
      }
      if (r.step !== state.step) {
        const delta = r.step - state.step;
        state.rotations = state.rotations.map(rotation => rotation + delta);
        state.step = r.step;
      }
      return { ok: true, kind: 'step', rotations: state.rotations.slice() };
    }

    if (r.kind === 'epoch') {
      // 重启：进入新代次。回退一个步进意味着新代次的位移假设同时含旧位置与旧位置-1。
      state.epoch = r.epoch;
      state.step = 0;
      if (r.backstep) {
        const base = state.rotations;
        const merged = new Set();
        for (const rotation of base) {
          merged.add(rotation);
          merged.add(rotation - 1);
        }
        state.rotations = [...merged].sort((a, b) => a - b);
      }
      note(`代次切换到 ${r.epoch}，回退=${r.backstep ? '是' : '否'}，位移假设 ${JSON.stringify(state.rotations)}`);
      return { ok: true, kind: 'epoch', rotations: state.rotations.slice() };
    }

    if (r.kind === 'tag' || r.kind === 'occupancy') {
      // 比当前代次更旧的记录（乱序到达或历史报文）只存档，绝不参与当前假设过滤。
      const stale = typeof r.epoch === 'number' && r.epoch < state.epoch;
      if (!stale && typeof r.epoch === 'number' && r.epoch !== state.epoch) {
        state.epoch = r.epoch;
        state.step = 0;
      }
      // 同代次内按局部步进差对齐共同位移。
      if (!stale && typeof r.step === 'number' && r.step !== state.step) {
        state.rotations = state.rotations.map(rotation => rotation + (r.step - state.step));
        state.step = r.step;
      }
      const before = currentStepRotations();
      const original = snapshot(r.device, r.epoch, r.step, before);
      let rotations = before;
      if (stale) {
        note(`收到旧代次 ${r.epoch} 记录（当前 ${state.epoch}），仅存档不改当前假设`);
      } else if (r.kind === 'tag') {
        const filtered = filterByCarrier(rotations, r.device, r.carrier);
        if (filtered.length === 0) {
          note(`标签 ${r.carrier} 与现有共同位移假设全部冲突，保留原始排位等待后续证据`);
        } else {
          rotations = filtered;
        }
      } else {
        const filtered = filterByOccupancy(rotations, r.device, r.used.length);
        if (filtered.length === 0) {
          note(`占用观察 used=${r.used.length} 与全部候选的在途占用矛盾，保留原始排位等待后续证据`);
        } else {
          rotations = filtered;
        }
      }
      state.rotations = rotations.slice();
      const current = snapshot(r.device, r.epoch, r.step, rotations);
      const record = {
        id: `obs-${state.observations.length + 1}`,
        kind: r.kind,
        stationId: r.device,
        epoch: r.epoch,
        step: r.step,
        at: r.at,
        carrier: r.carrier ?? null,
        used: r.used ? r.used.slice() : null,
        stale,
        original,
        current,
        narrowed: current.chairs.length < original.chairs.length,
      };
      state.observations.push(record);
      return { ok: true, kind: r.kind, observation: record };
    }

    if (r.kind === 'home') {
      // 原点校核：把共同位移锚定为记录里的真值（引擎不访问 sim，只认记录）。
      if (typeof r.epoch === 'number' && r.epoch !== state.epoch) {
        state.epoch = r.epoch;
        state.step = 0;
      }
      if (typeof r.step === 'number' && r.step !== state.step) state.step = r.step;
      const before = currentStepRotations();
      const original = snapshot(r.device, r.epoch, r.step, before);
      state.rotations = [r.rotation];
      const current = snapshot(r.device, r.epoch, r.step, state.rotations);
      const record = {
        id: `obs-${state.observations.length + 1}`,
        kind: 'home',
        stationId: r.device,
        epoch: r.epoch,
        step: r.step,
        at: r.at,
        carrier: current.chairs[0] ?? null,
        used: null,
        original,
        current,
        narrowed: true,
      };
      state.observations.push(record);
      note(`原点校核：${r.device} 锚定位移 ${r.rotation}，候选收敛为 ${current.chairs.join('|') || '空'}`);
      return { ok: true, kind: 'home', observation: record };
    }

    if (r.kind === 'unload') {
      return handleUnload(r);
    }

    note(`忽略未识别记录 ${r.kind}`);
    return { ok: false, reason: `未识别记录 ${r.kind}` };
  }

  // 训练箱交接：只在实际卸货证据与发货时的全部位移假设一致时闭环。
  function handleUnload(r) {
    const evidence = {
      at: r.at,
      carrier: r.carrier ?? null,
      load: r.load,
      slots: r.slots ?? null,
      identityProven: false,
    };

    // 占用清单只能随“可证闭环”的交接一起释放；证据不充分时绝不产生幽灵卸货。
    let affectedChair = null;
    const closed = [];
    for (const handoff of state.handoffs) {
      if (handoff.status !== 'in-transit' && handoff.status !== 'late') continue;
      handoff.evidence.push(evidence);
      // 发货时全部共同位移假设指向的候选；只有唯一载具时卸货证据才能闭环。
      const candidatesThen = candidatesAt(
        ring, stationOffset, handoff.fromStation, handoff.rotationsAtShip);
      const singleCarrier = candidatesThen.length === 1 ? candidatesThen[0] : null;

      if (singleCarrier != null && r.carrier === singleCarrier && r.load === handoff.load) {
        state.occupied[singleCarrier] = state.occupied[singleCarrier]
          .filter(item => item.load !== r.load);
        affectedChair = singleCarrier;
        handoff.status = 'delivered';
        handoff.deliveredAt = r.at;
        handoff.late = (r.at - handoff.shippedAt) > loopTicks;
        evidence.identityProven = true;
        closed.push(handoff);
        note(`训练箱 ${r.load} 在 ${r.carrier} 实际卸货闭环${handoff.late ? '（迟到）' : ''}`);
      } else if (singleCarrier != null && r.carrier != null && r.carrier !== singleCarrier) {
        // 另一只椅子的空位/卸货：明确不是本箱，绝不能当成已到。
        note(`卸货 ${r.load} 来自 ${r.carrier}，与交接 ${handoff.load} 的载具 ${singleCarrier} 不符，不闭环`);
      } else {
        // 遮挡或缺载具：仅留证据，交接继续在途等待可证卸货。
        note(`交接 ${handoff.load} 收到不充分卸货证据（载具=${r.carrier ?? '缺'}），继续追踪`);
      }
    }
    if (closed.length === 0) {
      note(`卸货证据 ${r.load}@${r.carrier ?? '缺'} 未闭环任何交接，在途占用保持不变`);
    }
    return { ok: true, kind: 'unload', affectedChair, closed: closed.map(h => h.id), evidence };
  }

  // 运行员动作 --------------------------------------------------------------
  function scanAction(stationId) {
    const gate = ensureFree(stationId);
    if (!gate.ok) return gate;
    occupyWindow(stationId, 'scan');
    const q = quota(stationId);
    note(`扫描动作登记于 ${stationId}，候选 ${q.candidateChairs.join('|') || '空'}`);
    return { ok: true, kind: 'scan', stationId, quota: q, busyUntil: state.busyUntil[stationId] };
  }

  function homeAction(stationId) {
    const gate = ensureFree(stationId);
    if (!gate.ok) return gate;
    occupyWindow(stationId, 'home');
    return { ok: true, kind: 'home', stationId, busyUntil: state.busyUntil[stationId] };
  }

  function addOrder({ load, slots, station, by }) {
    if (!stationIds.includes(station)) return { ok: false, reason: `未知站点 ${station}` };
    const order = {
      id: `order-${state.nextOrder++}`,
      load, slots, station, by: by ?? null,
      status: 'open', handoffId: null,
    };
    state.orders.push(order);
    note(`登记预约 ${order.id}（${load}，${slots} 座，${station}，时限 ${by ?? '无'}）`);
    return { ok: true, order };
  }

  function amendOrder(id, patch) {
    const order = state.orders.find(o => o.id === id);
    if (!order) return { ok: false, reason: `无此预约 ${id}` };
    if (order.status === 'fulfilled') return { ok: false, reason: '已发运预约不可改' };
    const before = { ...order };
    Object.assign(order, patch);
    note(`预约 ${id} 变更：${JSON.stringify(before)} -> ${JSON.stringify({ ...order })}`);
    return { ok: true, order, before };
  }

  function cancelOrder(id) {
    const order = state.orders.find(o => o.id === id);
    if (!order) return { ok: false, reason: `无此预约 ${id}` };
    if (order.status === 'fulfilled') return { ok: false, reason: '已发运预约不可撤' };
    order.status = 'cancelled';
    note(`预约 ${id} 撤销`);
    return { ok: true, order };
  }

  // 在可证保留空位先发运：候选唯一且保证空位足够，且站窗空闲、预约仍可兑现。
  function shipAction({ stationId, orderId, load, slots, awaitUnload = true }) {
    const gate = ensureFree(stationId);
    if (!gate.ok) return gate;
    const q = quota(stationId);
    if (!q.provable) {
      return {
        ok: false,
        reason: `不存在可证唯一空位：候选 ${q.candidateChairs.join('|') || '空'}，保证空位 ${q.guaranteedFree}`,
        quota: q,
      };
    }
    if (q.guaranteedFree < slots) {
      return { ok: false, reason: `保证空位 ${q.guaranteedFree} 不足 ${slots}，按规则不得按最大值承诺`, quota: q };
    }
    let order = null;
    if (orderId) {
      order = state.orders.find(o => o.id === orderId);
      if (!order) return { ok: false, reason: `无此预约 ${orderId}` };
      if (order.status !== 'open') return { ok: false, reason: `预约状态 ${order.status} 不可发运` };
      if (order.station !== stationId) return { ok: false, reason: '预约站点不一致' };
      if (order.by != null && state.now > order.by) return { ok: false, reason: '预约已超时' };
      if (order.slots !== slots || order.load !== load) {
        return { ok: false, reason: '发运货物/座位与预约不符' };
      }
    }
    const chair = q.candidateChairs[0];
    occupyWindow(stationId, 'ship');
    state.occupied[chair].push({ load, slots });
    const handoff = {
      id: `hand-${state.nextHandoff++}`,
      load, slots,
      carrier: chair,
      fromStation: stationId,
      rotationsAtShip: state.rotations.slice(),
      shippedAt: state.now,
      status: 'in-transit',
      late: false,
      deliveredAt: null,
      evidence: [],
    };
    state.handoffs.push(handoff);
    if (order) {
      order.status = 'fulfilled';
      order.handoffId = handoff.id;
    }
    if (!awaitUnload) {
      handoff.status = 'delivered';
      handoff.deliveredAt = state.now;
      handoff.evidence.push({ at: state.now, carrier: chair, load, identityProven: true, note: '免追' });
    }
    note(`发运 ${load}（${slots} 座）于 ${stationId} 的可证空位 ${chair}，交接 ${handoff.id}`);
    return { ok: true, chair, handoff, order, quota: quota(stationId) };
  }

  // 迟到检查：每拍可调用，超过一整圈仍在途的交接标 late（不闭环）。
  function sweepLate() {
    const flagged = [];
    for (const handoff of state.handoffs) {
      if (handoff.status === 'in-transit' && state.now - handoff.shippedAt > loopTicks) {
        handoff.status = 'late';
        flagged.push(handoff.id);
      }
    }
    return flagged;
  }

  // 从既有资料的 reserve 项恢复一条在途训练箱交接（其原始候选必须仍可查）。
  function seedReserve(item) {
    const handoff = {
      id: `hand-${state.nextHandoff++}`,
      load: item.load,
      slots: item.slots,
      carrier: item.carrier,
      fromStation: stationIds.find(id =>
        chairAt(ring, stationOffset, id, state.rotations[0]) === item.carrier) ?? null,
      rotationsAtShip: state.rotations.slice(),
      shippedAt: state.now,
      status: 'in-transit',
      late: false,
      deliveredAt: null,
      evidence: [],
      seeded: true,
    };
    state.handoffs.push(handoff);
    if (state.occupied[item.carrier]) {
      state.occupied[item.carrier].push({ load: item.load, slots: item.slots });
    }
    note(`恢复在途交接 ${handoff.id}：${item.load} @ ${item.carrier}`);
    return handoff;
  }

  function advanceClock(ticks = 1) {
    state.now += ticks;
    return sweepLate();
  }

  function view() {
    return {
      now: state.now,
      epoch: state.epoch,
      step: state.step,
      rotations: state.rotations.slice(),
      stations: Object.fromEntries(stationIds.map(id => [id, {
        candidates: candidates(id),
        quota: quota(id),
        busy: !stationFree(id),
        busyUntil: state.busyUntil[id],
      }])),
      occupied: Object.fromEntries(ring.map(chair => [chair, state.occupied[chair].slice()])),
      orders: state.orders.map(o => ({ ...o })),
      handoffs: state.handoffs.map(h => ({ ...h, evidence: h.evidence.length })),
      observations: state.observations.length,
      logTail: state.log.slice(-8),
    };
  }

  function ingestBatch(events) {
    const ordered = events.slice().sort((a, b) => {
      const ra = a.record ?? a;
      const rb = b.record ?? b;
      const atA = ra.at ?? 0;
      const atB = rb.at ?? 0;
      if (atA !== atB) return atA - atB;
      const kindGap = (KIND_ORDER[ra.kind] ?? 99) - (KIND_ORDER[rb.kind] ?? 99);
      if (kindGap !== 0) return kindGap;
      // 同刻同类：按来源会话与原始序号稳定排序，保持报文流内的相对次序。
      const sessionGap = String(a.session ?? '').localeCompare(String(b.session ?? ''));
      if (sessionGap !== 0) return sessionGap;
      return (a.seq ?? 0) - (b.seq ?? 0);
    });
    return ordered.map(ingest);
  }

  return {
    ring,
    stationIds,
    state,
    ingest,
    ingestBatch,
    quota,
    candidates,
    scanAction,
    homeAction,
    addOrder,
    amendOrder,
    cancelOrder,
    shipAction,
    sweepLate,
    advanceClock,
    stationFree,
    seedReserve,
    view,
  };
}
