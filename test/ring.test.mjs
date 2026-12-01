import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, chairAt, chairIndex, ringDistance, candidatesAt } from '../src/ring.mjs';

const ring = ['A', 'B', 'C', 'D'];
const stationOffset = { top: 0, bottom: 2 };

test('环序固定：位移为模环长的整体旋转，单椅相对次序不变', () => {
  assert.equal(chairAt(ring, stationOffset, 'top', 0), 'A');
  assert.equal(chairAt(ring, stationOffset, 'top', 1), 'B');
  assert.equal(chairAt(ring, stationOffset, 'top', 4), 'A');
  assert.equal(chairAt(ring, stationOffset, 'bottom', 0), 'C');
  assert.equal(chairAt(ring, stationOffset, 'bottom', 1), 'D');
  assert.equal(normalize(-1, 4), 3);
});

test('两站相隔固定椅位，任何共同位移下间距恒定', () => {
  for (const rotation of [0, 1, 2, 3, -1, 5]) {
    const top = chairAt(ring, stationOffset, 'top', rotation);
    const bottom = chairAt(ring, stationOffset, 'bottom', rotation);
    assert.equal(ringDistance(ring, top, bottom), 2);
  }
});

test('共同位移假设集合映射为候选集合并去重，保留环序', () => {
  assert.deepEqual(candidatesAt(ring, stationOffset, 'top', [0, 1]), ['A', 'B']);
  assert.deepEqual(candidatesAt(ring, stationOffset, 'top', [0, 4]), ['A']);
  assert.deepEqual(candidatesAt(ring, stationOffset, 'bottom', [0, 1]), ['C', 'D']);
  assert.throws(() => chairIndex(ring, 'Z'), /不在固定环序/);
});

test('未知站点被拒绝', () => {
  assert.throws(() => chairAt(ring, stationOffset, 'side', 0), /未知站点/);
});
