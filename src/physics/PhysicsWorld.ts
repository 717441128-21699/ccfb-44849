import * as CANNON from 'cannon-es';
import { CABLE_SPECS, CURRENT_DRAG, RAFT_SIZE, RAFT_THICKNESS } from '../game/config';
import { segmentWeight } from '../game/forceModel';
import type { GameState, RaftState } from '../game/types';

interface BodyEntry {
  raft: RaftState;
  body: CANNON.Body;
  /** 运行期平衡吃水目标 y */
  targetY: number;
}

export interface SeaSample {
  flow: { x: number; z: number };
  wind: number;
  waveHeight: number;
  inTyphoon: boolean;
}

/**
 * Cannon-es 刚体世界:
 * - 每排一个 Box 刚体,质量=框+浮球+吊串总重
 * - 浮力用自定义弹簧力(目标吃水由受力模型 evaluateRaft 给出)
 * - 水流/风用速度差拖曳力
 * - 未断锚缆=锚点到刚体的弹簧力,刚度取缆绳参数
 * - 断缆后弹簧移除,刚体随流漂移;刚体间接触由 cannon 接触求解
 * 断缆阈值与赔偿由经营层解析模型权威结算,物理层负责运动与碰撞响应。
 */
export class PhysicsWorld {
  world: CANNON.World;
  private entries = new Map<string, BodyEntry>();
  private seabed: CANNON.Body;
  private tmpEuler = new CANNON.Vec3();
  onCollide: ((a: string, b: string) => void) | null = null;

  constructor() {
    this.world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.82, 0) });
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    this.world.allowSleep = false;
    const mat = new CANNON.Material('raft');
    const contact = new CANNON.ContactMaterial(mat, mat, {
      friction: 0.3,
      restitution: 0.25
    });
    this.world.addContactMaterial(contact);
    this.world.defaultContactMaterial.friction = 0.4;

    this.seabed = new CANNON.Body({ mass: 0, shape: new CANNON.Plane() });
    this.seabed.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    this.seabed.position.set(0, -3.2, 0);
    this.world.addBody(this.seabed);
  }

  private massOf(raft: RaftState): number {
    return raft.segments.reduce((a, s) => a + segmentWeight(s), 0);
  }

  /** 按引擎状态增删刚体 */
  sync(raft: RaftState): void {
    const existing = this.entries.get(raft.id);
    if (raft.status === 'lost') {
      if (existing) {
        this.world.removeBody(existing.body);
        this.entries.delete(raft.id);
      }
      return;
    }
    if (!existing) {
      const mass = Math.max(40, this.massOf(raft));
      const body = new CANNON.Body({
        mass,
        shape: new CANNON.Box(new CANNON.Vec3(RAFT_SIZE / 2, RAFT_THICKNESS / 2, RAFT_SIZE / 2)),
        position: new CANNON.Vec3(raft.x, raft.deckY || 0.1, raft.z),
        linearDamping: 0.55,
        angularDamping: 0.95
      });
      // 浮排视为水平刚体:锁定翻滚/俯仰,只保留绕 Y 轴顺流转向
      body.angularFactor.set(0, 1, 0);
      body.addEventListener('collide', (e: { body: CANNON.Body }) => {
        const other = this.findByBody(e.body);
        const me = this.findByBody(body);
        if (other && me) this.onCollide?.(me, other);
      });
      this.world.addBody(body);
      this.entries.set(raft.id, { raft, body, targetY: Math.max(-2.5, raft.deckY || 0.1) });
    } else {
      existing.raft = raft;
      existing.body.mass = Math.max(40, this.massOf(raft));
      existing.body.updateMassProperties();
      existing.targetY = Math.max(-2.5, raft.deckY || 0.1);
    }
  }

  syncAll(state: GameState): void {
    const live = new Set<string>();
    for (const r of state.rafts) {
      if (r.bayId !== state.bayId) continue;
      live.add(r.id);
      this.sync(r);
    }
    for (const [id, e] of this.entries) {
      if (!live.has(id)) {
        this.world.removeBody(e.body);
        this.entries.delete(id);
      }
    }
  }

  private findByBody(body: CANNON.Body): string | null {
    for (const [id, e] of this.entries) if (e.body === body) return id;
    return null;
  }

  getBody(id: string): CANNON.Body | undefined {
    return this.entries.get(id)?.body;
  }

  /** 写回刚体坐标到经营状态(漂移排用) */
  writeBack(): void {
    for (const e of this.entries.values()) {
      e.raft.x = e.body.position.x;
      e.raft.z = e.body.position.z;
    }
  }

  step(dt: number, seaOf: (raft: RaftState) => SeaSample, time: number): void {
    for (const e of this.entries.values()) {
      const { raft, body } = e;
      const sea = seaOf(raft);

      // 角向:X/Z 已用 angularFactor 锁定,仅保留轻微偏航阻尼
      body.quaternion.toEuler(this.tmpEuler);
      body.torque.y += -body.angularVelocity.y * body.mass * 2.0;

      // 浮力:以受力模型给出的平衡吃水为目标的阻尼弹簧力,叠加波浪起伏
      const bob = sea.waveHeight * 0.12 * Math.sin(time * 1.7 + body.position.x * 0.3);
      const target = e.targetY + bob;
      const k = body.mass * 14;
      const buoy = Math.max(-body.mass * 4, (target - body.position.y) * k - body.velocity.y * body.mass * 3.2);
      body.applyForce(new CANNON.Vec3(0, buoy, 0), body.position);

      // 水流拖曳(速度差)
      const vx = sea.flow.x - body.velocity.x;
      const vz = sea.flow.z - body.velocity.z;
      body.applyForce(
        new CANNON.Vec3(CURRENT_DRAG * vx, 0, CURRENT_DRAG * vz),
        body.position
      );
      // 风压(沿流向的水平力)
      const f = Math.hypot(sea.flow.x, sea.flow.z);
      if (f > 0.01) {
        const windF = 0.062 * 4.2 * sea.wind * sea.wind;
        body.applyForce(
          new CANNON.Vec3((sea.flow.x / f) * windF, 0, (sea.flow.z / f) * windF),
          body.position
        );
      }

      // 锚缆弹簧:只对在锚排的未断缆
      if (raft.status === 'normal' || raft.status === 'sunk') {
        const intact = raft.cables.filter((c) => !c.broken);
        for (const c of intact) {
          const spec = CABLE_SPECS[c.kind];
          const dx = c.anchorX - body.position.x;
          const dz = c.anchorZ - body.position.z;
          const dist = Math.hypot(dx, dz);
          // 缆长约 5m 内松弛,超过后线性拉伸
          const slack = 4.2;
          if (dist > slack) {
            const stretch = dist - slack;
            const force = Math.min(spec.strength * 9.82, spec.stiffness * stretch);
            const nx = dx / dist;
            const nz = dz / dist;
            body.applyForce(
              new CANNON.Vec3(nx * force, 0, nz * force),
              body.position
            );
            c.tension = force / 9.82;
          } else {
            c.tension = 0;
          }
        }
      }
    }
    this.world.step(Math.min(dt, 1 / 30));
  }
}
