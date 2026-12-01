// 场景与合成资料装载：把 fixtures 的既有词汇（ring/stationOffset/chairs/epochs/
// reserve/orders/offers/budget）适配为模拟与引擎可用的场景。

import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export async function readVerified(folder = 'fixtures') {
  const manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'));
  const recordsBytes = await readFile(join(folder, 'records.json'));
  if (createHash('sha256').update(recordsBytes).digest('hex') !== manifest['records.json']) {
    throw new Error('资料原始字节与清单不符 records.json');
  }
  return JSON.parse(recordsBytes.toString('utf8'));
}

// 默认培训场景：两站相隔两位，上站读牌可能被遮，下站只能报座位实占，
// 重启回退概率固定，保证演示可复现。
export function defaultScenario(overrides = {}) {
  return {
    ring: ['A', 'B', 'C', 'D'],
    stationOffset: { top: 0, bottom: 2 },
    chairs: { A: 2, B: 3, C: 2, D: 2 },
    seed: 42,
    backstep: 1, // 演示中每次重启都回退一个步进，确保题设故障必现
    devices: {
      top: { scanner: true, occluders: 0.35, windowCost: { scan: 1, home: 2, ship: 1 } },
      bottom: { scanner: false, windowCost: { scan: 1, home: 2, ship: 1 } },
    },
    ...overrides,
  };
}

// 从既有 records.json 构建场景（设备能力按 offers/events 推断）。
export function scenarioFromRecords(records) {
  const devices = {};
  const stations = Object.keys(records.stationOffset);
  // 旧代次的读牌不代表当前设备能力：只按最新代次仍出现 tag 的站点认定可读牌。
  const latestEpoch = Math.max(...records.events.map(e => e.epoch));
  const tagStations = new Set(
    records.events.filter(e => e.kind === 'tag' && e.epoch === latestEpoch).map(e => e.device));
  for (const station of stations) {
    devices[station] = {
      scanner: tagStations.has(station),
      occluders: 0,
      windowCost: { scan: 1, home: 2, ship: 1 },
    };
  }
  for (const offer of records.offers ?? []) {
    if (offer.kind === 'home' || offer.kind === 'scan' || offer.kind === 'ship') {
      devices[offer.station].windowCost[offer.kind] = offer.cost;
    }
  }
  const firstEpoch = Object.keys(records.epochs ?? {})
    .map(Number).sort((a, b) => a - b)[0];
  const initialRotations = firstEpoch != null
    ? records.epochs[String(firstEpoch)].offsetChoices.slice() : [0];
  // 资料事件可能直接从某个重启代次的局部步开始，引擎从同一坐标起步，避免步进差重复计算。
  const epochSeen = records.events
    .filter(e => typeof e.epoch === 'number').map(e => e.epoch);
  const initialEpoch = epochSeen.length ? Math.max(...epochSeen) : 1;
  const stepsOfEpoch = records.events
    .filter(e => e.epoch === initialEpoch && typeof e.step === 'number')
    .map(e => e.step);
  const initialStep = stepsOfEpoch.length ? Math.min(...stepsOfEpoch) : 0;
  return {
    ring: records.ring.slice(),
    stationOffset: { ...records.stationOffset },
    chairs: { ...records.chairs },
    devices,
    seed: 7,
    backstep: Object.values(records.epochs ?? {}).some(e => e.offsetChoices.length > 1) ? 1 : 0,
    initialRotations,
    initialEpoch,
    initialStep,
    budget: records.budget,
  };
}
