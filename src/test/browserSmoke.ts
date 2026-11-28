// 浏览器端自动冒烟:挂载到 window,由 headless 浏览器页面调用
import { GameEngine } from '../game/engine';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import type { RaftState } from '../game/types';

export interface SmokeResult {
  errors: string[];
  steps: string[];
}

declare global {
  interface Window {
    __smoke: () => Promise<SmokeResult>;
  }
}

window.__smoke = async () => {
  const errors: string[] = [];
  const steps: string[] = [];
  const origErr = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(' '));
    origErr.apply(console, args);
  };
  window.addEventListener('error', (e) => errors.push('window.error: ' + e.message));

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const click = (sel: string) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) throw new Error('缺少元素: ' + sel);
    el.click();
  };

  try {
    const engine = (window as unknown as { __engine?: GameEngine }).__engine;
    if (!engine) throw new Error('引擎未暴露到 window');
    steps.push('引擎启动,初始日期 D' + engine.state.day);

    // 通过选址页卡片触发 enterBay(与真实点击同路径)
    const app = (window as unknown as { __app?: { renderPanel: () => void } }).__app;
    app?.renderPanel();
    await wait(50);
    const bayCard = document.querySelector<HTMLElement>('[data-bay="mid"]');
    if (!bayCard) throw new Error('选址卡片未渲染');
    bayCard.click();
    await wait(500);
    if (!document.querySelector('#canvas-wrap canvas')) throw new Error('Three.js canvas 未创建');
    steps.push('进驻中湾,3D canvas 已渲染');

    // 切到搭建页
    document.querySelector<HTMLElement>('[data-page="build"]')!.click();
    await wait(100);
    const cells = document.querySelectorAll('[data-act="build-here"]');
    if (!cells.length) throw new Error('搭建页没有锚缆方案卡片');
    // 直接通过引擎建排,绕过 raycaster(无头环境指针事件不稳定)
    let built = false;
    let raft!: RaftState;
    outer: for (let row = 0; row < engine.bay.rows; row++) {
      for (let col = 0; col < engine.bay.cols; col++) {
        if (engine.canBuild(col, row).ok && engine.buildRaft(col, row, 'nylon')) {
          raft = engine.state.rafts.find((r) => r.owner === 'player')!;
          built = true;
          break outer;
        }
      }
    }
    if (!built) throw new Error('引擎建排失败:' + engine.state.logs[0]?.text);
    engine.state.selectedRaftId = raft.id;
    steps.push('尼龙排下水');
    for (let i = 0; i < 16; i++) {
      engine.addRopes(raft.id, i, 4);
      engine.addFloats(raft.id, i, 3);
    }
    steps.push('16 段挂满吊串与浮球');

    // 跑 30 天:无头环境 rAF 可能被虚拟时间冻结,直接驱动引擎作为兜底
    document.querySelector<HTMLButtonElement>('#btn-pause')!.click();
    engine.state.speed = 4;
    for (let i = 0; i < 60 && engine.state.day < 10; i++) {
      engine.advance(0.5);
      await wait(20);
    }
    if (engine.state.day < 10) throw new Error('时间没有推进,day=' + engine.state.day);
    steps.push(`时间推进到第 ${engine.state.day} 天,样段蚝重 ${raft.segments[0].oysterWeight.toFixed(1)}kg`);

    // 四个页面都渲染一遍
    for (const p of ['site', 'build', 'live', 'settle']) {
      click(`[data-page="${p}"]`);
      await wait(150);
      if (!document.querySelector('#panel')!.children.length) throw new Error(p + ' 页面板为空');
    }
    steps.push('四个页面切换无异常');

    // 加固 + 提前收
    engine.reinforce(raft.id);
    if (raft.cables.length < 6) throw new Error('加固后缆绳数量不对');
    steps.push('台风加固:缆绳 ' + raft.cables.length + ' 条');
    engine.earlyRetrieve(raft.id);
    steps.push('提前收排完成,余额 ' + Math.round(engine.state.money));

    // 物理世界步进不报错
    const phys = (window as unknown as { __physics?: PhysicsWorld }).__physics;
    if (phys) {
      phys.syncAll(engine.state);
      phys.step(0.05, () => ({ flow: { x: 0.4, z: 0.1 }, wind: 8, waveHeight: 0.6, inTyphoon: false }), 1);
      steps.push('cannon-es 物理步进正常');
    }
  } catch (e) {
    errors.push('冒烟异常: ' + (e instanceof Error ? e.stack ?? e.message : String(e)));
  }
  return { errors, steps };
};
