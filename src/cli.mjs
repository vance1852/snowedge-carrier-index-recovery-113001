// 桌面 REPL 控制台：运行员用文字命令驱动模拟设备与发运校核。
// 运行：node src/cli.mjs            （默认培训场景）
//       node src/cli.mjs fixtures   （回放既有资料目录的场景配置）

import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { createDesk } from './desk.mjs';
import { defaultScenario, readVerified, scenarioFromRecords } from './scenario.mjs';

async function buildScenario(arg) {
  if (!arg) return defaultScenario();
  const records = await readVerified(arg);
  return scenarioFromRecords(records);
}

function printView(desk) {
  const v = desk.view();
  console.log(`\n[时钟 ${v.now} | 代次 ${v.epoch} | 局部步 ${v.step} | 位移假设 ${JSON.stringify(v.rotations)}]`);
  for (const [station, s] of Object.entries(v.stations)) {
    console.log(`  ${station}: 候选=${s.candidates.join('|') || '无'} ` +
      `保证空位=${s.quota.guaranteedFree} 可证唯一=${s.quota.provable} ` +
      `${s.busy ? `窗口占用至 ${s.busyUntil}` : '窗口空闲'}`);
  }
  console.log('  在途占用:', Object.entries(v.occupied)
    .filter(([, list]) => list.length).map(([c, list]) => `${c}:${list.map(x => x.load).join('+')}`).join(' ') || '无');
  console.log('  交接:', v.handoffs.map(h => `${h.load}@${h.carrier ?? '?'}=${h.status}${h.late ? '(迟到)' : ''}`).join(' ') || '无');
  console.log('  预约:', v.orders.map(o => `${o.id}:${o.load}:${o.status}`).join(' ') || '无');
}

const HELP = `
命令：
  status                 查看当前校核台全貌
  tick [n]               电机运转 n 拍（默认 1）
  start | pause | restart [backstep=0|1]   电机控制
  scan <station> [occlude]   在一站扫描下一吊椅（occlude 强制贴牌被遮）
  home <station>         模拟原点校核
  ship <station> <load> <slots> [orderId]   仅在可证保留空位时发运
  unload <chair> <load>  上报实际卸货（含迟到）
  order <station> <load> <slots> [by]   登记预约
  amend <orderId> <field=value> ...     改预约（如 by=20 slots=2）
  cancel <orderId>       撤预约
  truth <station>        查看模拟器真值（教学对照，引擎不可见）
  help | quit
`;

async function main() {
  const scenario = await buildScenario(process.argv[2]);
  const desk = createDesk(scenario);
  await desk.startMotor();
  const rl = createInterface({ input, output });
  console.log('桌面模拟设备接入与发运校核台（未连接真实索道）');
  console.log(`环序 ${scenario.ring.join('->')}，站点 ${Object.keys(scenario.stationOffset).join('、')}`);
  printView(desk);
  console.log(HELP);
  rl.setPrompt('desk> ');
  if (input.isTTY) rl.prompt();

  for await (const raw of rl) {
    const trimmed = raw.trim();
    if (!trimmed) {
      if (input.isTTY) rl.prompt();
      continue;
    }
    const [cmd, ...args] = trimmed.split(/\s+/);
    try {
      if (cmd === 'quit' || cmd === 'exit') {
        console.log('退出。');
        break;
      }
      else if (cmd === 'help') console.log(HELP);
      else if (cmd === 'status') printView(desk);
      else if (cmd === 'tick') await desk.tick(Number(args[0] ?? 1));
      else if (cmd === 'start') await desk.startMotor();
      else if (cmd === 'pause') await desk.pauseMotor();
      else if (cmd === 'restart') {
        const opt = args[0]?.startsWith('backstep=')
          ? { backstep: args[0].split('=')[1] === '1' } : {};
        await desk.restartMotor(opt);
      } else if (cmd === 'scan') {
        const r = await desk.scan(args[0], { forceOcclude: args[1] === 'occlude' });
        console.log(JSON.stringify(r.ok ? {
          ok: true, blocked: r.blocked, records: r.events.map(e => e.record.kind),
          quota: r.quota.guaranteedFree,
        } : r, null, 1));
      } else if (cmd === 'home') {
        const r = await desk.home(args[0]);
        console.log(JSON.stringify(r.ok ? { ok: true, candidates: r.candidates } : r, null, 1));
      } else if (cmd === 'ship') {
        const [stationId, load, slots, orderId] = args;
        const r = await desk.ship({ stationId, load, slots: Number(slots), orderId });
        console.log(JSON.stringify(r, null, 1));
      } else if (cmd === 'unload') {
        desk.unload(args[0], args[1]);
        await desk.relay();
        console.log('卸货记录已入校核引擎');
      } else if (cmd === 'order') {
        const [station, load, slots, by] = args;
        console.log(JSON.stringify(desk.addOrder({
          station, load, slots: Number(slots), by: by ? Number(by) : null,
        }), null, 1));
      } else if (cmd === 'amend') {
        const [id, ...pairs] = args;
        const patch = Object.fromEntries(pairs.map(p => {
          const [k, val] = p.split('=');
          return [k, /^\d+$/.test(val) ? Number(val) : val];
        }));
        console.log(JSON.stringify(desk.amendOrder(id, patch), null, 1));
      } else if (cmd === 'cancel') {
        console.log(JSON.stringify(desk.cancelOrder(args[0]), null, 1));
      } else if (cmd === 'truth') {
        console.log(JSON.stringify(desk.truth(args[0]), null, 1));
      } else {
        console.log('未知命令，输入 help 查看用法');
      }
      if (!['help', 'status', 'truth'].includes(cmd)) printView(desk);
    } catch (err) {
      console.log('操作失败:', err.message);
    }
    if (input.isTTY) rl.prompt();
  }
  rl.close();
}

main().catch(err => {
  console.error('启动失败:', err);
  process.exit(1);
});
