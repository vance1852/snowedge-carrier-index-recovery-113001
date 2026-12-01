// 固定环序与里程位置的纯几何计算。
// 吊椅在环上的物理次序永远不变；变化的只是环相对站端的整体位移（rotation）。
// 本模块不持有任何设备观测或推断状态，便于独立测试。

export function normalize(index, size) {
  if (size <= 0) throw new Error('环长必须为正数');
  return ((index % size) + size) % size;
}

export function chairIndex(ring, chair) {
  const i = ring.indexOf(chair);
  if (i < 0) throw new Error(`吊椅 ${chair} 不在固定环序中`);
  return i;
}

// 站端在环位移为 rotation 时，正对该站的吊椅。
export function chairAt(ring, stationOffset, stationId, rotation) {
  const size = ring.length;
  if (!(stationId in stationOffset)) throw new Error(`未知站点 ${stationId}`);
  return ring[normalize(stationOffset[stationId] + rotation, size)];
}

// 环上从 from 到 to 沿运行方向相隔的椅位数（0..size-1）。
export function ringDistance(ring, from, to) {
  return normalize(chairIndex(ring, to) - chairIndex(ring, from), ring.length);
}

// 给定一组候选整体位移，求某站正对吊椅的候选集合（按环序去重）。
// rotations 为共同位移的全部可能取值；候选必须同时满足共同位移与固定环序。
export function candidatesAt(ring, stationOffset, stationId, rotations) {
  const seen = new Set();
  const out = [];
  for (const rotation of rotations) {
    const chair = chairAt(ring, stationOffset, stationId, rotation);
    if (!seen.has(chair)) {
      seen.add(chair);
      out.push(chair);
    }
  }
  return out;
}

// 由候选吊椅反推与之一致的位移取值（相对环长取模后的代表值，按数值排序）。
export function rotationsForChair(ring, stationOffset, stationId, chair) {
  const size = ring.length;
  const target = chairIndex(ring, chair);
  return [normalize(target - stationOffset[stationId], size)];
}

// 两个候选列表是否同序（用于校核共同位移下两站观测是否相容）。
export function sameRingOrder(ring, listA, listB) {
  if (listA.length !== listB.length) return false;
  return listA.every((chair, i) => ringDistance(ring, listA[0], chair) ===
    ringDistance(ring, listB[0], listB[i]));
}
