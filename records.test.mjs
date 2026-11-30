import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test("两站同一步进但相隔两个固定位置，旧读牌来自不同代。", async () => {
  const source = new URL('./fixtures/records.json', import.meta.url);
  const records = JSON.parse(await readFile(source, 'utf8'));
  assert.notEqual(records.stationOffset.top,records.stationOffset.bottom);
  assert.notEqual(records.events[0].epoch,records.events[2].epoch);
  assert.equal(records.epochs["2"].offsetChoices.length,2);
});
