import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CELL_SIZE, FLOAT_DROP, RAFT_GRID, RAFT_SIZE, ROPE_LENGTH } from '../game/config';
import { depthAt, flowAxis, speed, type BayDef } from '../game/bays';
import { evaluateRaft } from '../game/forceModel';
import type { GameState, RaftState, TyphoonState } from '../game/types';
import type { PhysicsWorld } from '../physics/PhysicsWorld';

interface RaftView {
  group: THREE.Group;
  cableLine: THREE.LineSegments;
  anchors: THREE.Group;
  ring: THREE.Mesh;
  signature: string;
}

export interface CellHit {
  col: number;
  row: number;
  raftId?: string;
}

const waterVertex = /* glsl */ `
  uniform float uTime;
  uniform float uAmp;
  varying vec3 vWorld;
  varying float vWave;
  void main() {
    vec3 p = position;
    float w = sin(p.x * 0.18 + uTime * 1.4) * 0.5
            + sin(p.z * 0.23 + uTime * 1.1) * 0.35
            + sin((p.x + p.z) * 0.11 + uTime * 0.7) * 0.25;
    p.y += w * uAmp;
    vWave = w;
    vec4 wp = modelMatrix * vec4(p, 1.0);
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const waterFragment = /* glsl */ `
  uniform vec3 uDeep;
  uniform vec3 uShallow;
  uniform float uTime;
  varying vec3 vWorld;
  varying float vWave;
  void main() {
    vec3 viewDir = normalize(cameraPosition - vWorld);
    float fresnel = pow(1.0 - max(dot(viewDir, vec3(0.0, 1.0, 0.0)), 0.0), 2.2);
    vec3 col = mix(uDeep, uShallow, 0.25 + vWave * 0.12);
    col = mix(col, vec3(0.55, 0.78, 0.85), fresnel * 0.7);
    gl_FragColor = vec4(col, 0.84);
  }
`;

export class VisualWorld {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  private bay: BayDef;
  private raftViews = new Map<string, RaftView>();
  private cellMeshes: THREE.Mesh[] = [];
  private arrows: THREE.ArrowHelper[] = [];
  private flowTimer = 0;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private pointerActive = false;
  private waterMat: THREE.ShaderMaterial;
  private typhoonGroup = new THREE.Group();
  private physics: PhysicsWorld;
  onPick: ((hit: CellHit | null) => void) | null = null;
  private hoverRing: THREE.Mesh;
  private camTarget = new THREE.Vector3();
  private camPos = new THREE.Vector3();
  private camLerp = 1;

  constructor(container: HTMLElement, bay: BayDef, physics: PhysicsWorld) {
    this.bay = bay;
    this.physics = physics;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.scene.fog = new THREE.FogExp2(0x9fc4d4, 0.0085);
    this.scene.background = new THREE.Color(0xaed2e2);

    this.camera = new THREE.PerspectiveCamera(52, container.clientWidth / container.clientHeight, 0.1, 800);
    this.camera.position.set(60, 55, 70);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.48;
    this.controls.minDistance = 12;
    this.controls.maxDistance = 220;

    const hemi = new THREE.HemisphereLight(0xeaf7ff, 0x2a4a55, 1.35);
    const sun = new THREE.DirectionalLight(0xfff4dd, 2.0);
    sun.position.set(40, 70, 25);
    this.scene.add(hemi, sun);

    this.waterMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uAmp: { value: 0.22 },
        uDeep: { value: new THREE.Color(0x155a78) },
        uShallow: { value: new THREE.Color(0x4aa3bd) }
      },
      vertexShader: waterVertex,
      fragmentShader: waterFragment,
      transparent: true,
      opacity: 0.86,
      side: THREE.DoubleSide
    });
    const water = new THREE.Mesh(new THREE.PlaneGeometry(600, 600, 96, 96), this.waterMat);
    water.rotation.x = -Math.PI / 2;
    this.scene.add(water);

    this.buildSeabed();
    this.buildGrid();
    this.scene.add(this.typhoonGroup);

    this.hoverRing = new THREE.Mesh(
      new THREE.RingGeometry(CELL_SIZE * 0.42, CELL_SIZE * 0.48, 40),
      new THREE.MeshBasicMaterial({ color: 0xffe27a, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
    );
    this.hoverRing.rotation.x = -Math.PI / 2;
    this.hoverRing.visible = false;
    this.scene.add(this.hoverRing);

    this.renderer.domElement.addEventListener('pointermove', (e) => {
      this.onPointerMove(e, container);
      this.pointerActive = true;
    });
    this.renderer.domElement.addEventListener('pointerleave', () => {
      this.pointerActive = false;
      this.hoverRing.visible = false;
    });
    this.renderer.domElement.addEventListener('click', () => this.onClick());
    window.addEventListener('resize', () => this.resize(container));

    const c = this.bayCenter();
    this.controls.target.copy(c);
    this.setView('site');
  }

  bayCenter(): THREE.Vector3 {
    return new THREE.Vector3((this.bay.cols * CELL_SIZE) / 2, 0, (this.bay.rows * CELL_SIZE) / 2);
  }

  private buildSeabed(): void {
    const w = this.bay.cols * CELL_SIZE + 30;
    const d = this.bay.rows * CELL_SIZE + 30;
    const geo = new THREE.PlaneGeometry(w, d, this.bay.cols * 4, this.bay.rows * 4);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const col = x / CELL_SIZE - 0.5;
      const row = z / CELL_SIZE - 0.5;
      const depth = depthAt(this.bay, col + (this.bay.cols - 1) / 2, row + (this.bay.rows - 1) / 2, 6);
      pos.setY(i, -depth - 0.4);
    }
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: 0x33505c, roughness: 0.95, metalness: 0 });
    const bed = new THREE.Mesh(geo, mat);
    bed.position.copy(this.bayCenter());
    this.scene.add(bed);
  }

  private buildGrid(): void {
    const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.16, side: THREE.DoubleSide });
    const lineMat = new THREE.LineBasicMaterial({ color: 0xbfe6f2, transparent: true, opacity: 0.22 });
    for (let row = 0; row < this.bay.rows; row++) {
      for (let col = 0; col < this.bay.cols; col++) {
        const x = (col + 0.5) * CELL_SIZE;
        const z = (row + 0.5) * CELL_SIZE;
        const quad = new THREE.Mesh(new THREE.PlaneGeometry(CELL_SIZE - 0.5, CELL_SIZE - 0.5), mat.clone());
        quad.rotation.x = -Math.PI / 2;
        quad.position.set(x, -depthAt(this.bay, col, row, 6) - 0.25, z);
        quad.userData = { type: 'cell', col, row };
        this.scene.add(quad);
        this.cellMeshes.push(quad);

        const pts = [
          new THREE.Vector3(x - CELL_SIZE / 2, 0.15, z - CELL_SIZE / 2),
          new THREE.Vector3(x + CELL_SIZE / 2, 0.15, z - CELL_SIZE / 2),
          new THREE.Vector3(x + CELL_SIZE / 2, 0.15, z + CELL_SIZE / 2),
          new THREE.Vector3(x - CELL_SIZE / 2, 0.15, z + CELL_SIZE / 2),
          new THREE.Vector3(x - CELL_SIZE / 2, 0.15, z - CELL_SIZE / 2)
        ];
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat);
        this.scene.add(line);

        const arrow = new THREE.ArrowHelper(
          new THREE.Vector3(1, 0, 0),
          new THREE.Vector3(x, 0.35, z),
          1,
          0x63ffd8,
          0.6,
          0.35
        );
        (arrow.line.material as THREE.LineBasicMaterial).linewidth = 2;
        this.scene.add(arrow);
        this.arrows.push(arrow);
      }
    }
  }

  setCellColors(colors: Map<string, number>): void {
    for (const m of this.cellMeshes) {
      const key = `${m.userData.col}-${m.userData.row}`;
      const hex = colors.get(key);
      if (hex !== undefined) (m.material as THREE.MeshBasicMaterial).color.setHex(hex);
    }
  }

  updateFlow(getFlow: (col: number, row: number) => { x: number; z: number; factor: number }): void {
    let idx = 0;
    for (let row = 0; row < this.bay.rows; row++) {
      for (let col = 0; col < this.bay.cols; col++) {
        const f = getFlow(col, row);
        const arrow = this.arrows[idx++];
        const sp = speed(f);
        arrow.visible = sp > 0.03;
        if (!arrow.visible) continue;
        arrow.setDirection(new THREE.Vector3(f.x / sp, 0, f.z / sp));
        arrow.setLength(Math.min(4.2, 0.9 + sp * 3.2), 0.55, 0.32);
        const c = new THREE.Color().setHSL(0.45 + (1 - f.factor) * 0.12, 0.75, 0.55);
        arrow.setColor(c);
      }
    }
  }

  private signatureOf(r: RaftState): string {
    return (
      r.status +
      '|' +
      r.segments.map((s) => `${s.ropes},${s.floats},${s.alive ? 1 : 0},${s.oysterWeight.toFixed(0)}`).join('/') +
      '|' +
      r.cables.map((c) => (c.broken ? 'b' : 'k')).join('')
    );
  }

  syncRafts(state: GameState): void {
    const live = new Set<string>();
    for (const r of state.rafts) {
      if (r.bayId !== this.bay.id) continue;
      live.add(r.id);
      const sig = this.signatureOf(r);
      let view = this.raftViews.get(r.id);
      if (!view || view.signature !== sig) {
        if (view) {
          this.scene.remove(view.group);
          view.group.traverse((o) => {
            if (o instanceof THREE.Mesh) o.geometry.dispose();
          });
        }
        view = this.buildRaftView(r, sig);
        this.raftViews.set(r.id, view);
        this.scene.add(view.group);
      }
      const body = this.physics.getBody(r.id);
      if (body) {
        view.group.position.set(body.position.x, body.position.y, body.position.z);
        view.group.quaternion.set(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w);
      } else {
        view.group.position.set(r.x, r.deckY || 0.1, r.z);
      }
      view.ring.visible = state.selectedRaftId === r.id;
      // 下沉/失联着色
      const tint = r.status === 'sunk' ? 0xa84a38 : r.owner === 'player' ? 0xffb44d : 0x9b8a68;
      view.group.traverse((o) => {
        if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshStandardMaterial && o.userData.frame) {
          o.material.color.setHex(tint);
          o.material.emissive.setHex(r.status === 'sunk' ? 0x4a1208 : r.owner === 'player' ? 0x5a3208 : 0x000000);
        }
      });
      this.updateCables(r, view);
    }
    for (const [id, view] of this.raftViews) {
      if (!live.has(id)) {
        this.scene.remove(view.group);
        this.raftViews.delete(id);
      }
    }
  }

  private buildRaftView(r: RaftState, signature: string): RaftView {
    const group = new THREE.Group();
    const frameMat = new THREE.MeshStandardMaterial({
      color: r.owner === 'player' ? 0xffb44d : 0x9b8a68,
      roughness: 0.7,
      emissive: r.owner === 'player' ? 0x5a3208 : 0x000000,
      emissiveIntensity: r.owner === 'player' ? 0.55 : 0
    });
    frameMat.userData = { frame: true };
    const poleGeoX = new THREE.BoxGeometry(RAFT_SIZE, 0.14, 0.14);
    const poleGeoZ = new THREE.BoxGeometry(0.14, 0.14, RAFT_SIZE);
    for (let i = 0; i <= RAFT_GRID; i++) {
      const off = -RAFT_SIZE / 2 + i * (RAFT_SIZE / RAFT_GRID);
      const px = new THREE.Mesh(poleGeoX, frameMat);
      px.position.set(0, 0.05, off);
      px.userData = { type: 'raft', id: r.id, frame: true };
      const pz = new THREE.Mesh(poleGeoZ, frameMat);
      pz.position.set(off, 0.05, 0);
      pz.userData = { type: 'raft', id: r.id, frame: true };
      group.add(px, pz);
    }

    const floatGeo = new THREE.SphereGeometry(0.24, 10, 8);
    const floatMat = new THREE.MeshStandardMaterial({ color: 0xf2e8c8, roughness: 0.6 });
    const ropeGeo = new THREE.CylinderGeometry(0.02, 0.02, ROPE_LENGTH, 5);
    const ropeMat = new THREE.MeshStandardMaterial({ color: 0x4a3b2c, roughness: 1 });
    const oysterGeo = new THREE.SphereGeometry(0.16, 8, 6);
    const oysterMat = new THREE.MeshStandardMaterial({ color: 0x6e6a63, roughness: 1 });
    const deadMat = new THREE.MeshStandardMaterial({ color: 0x3a2f28, roughness: 1 });

    r.segments.forEach((seg, idx) => {
      const cx = (idx % RAFT_GRID) - 1.5;
      const cz = Math.floor(idx / RAFT_GRID) - 1.5;
      const centerX = cx * 2;
      const centerZ = cz * 2;
      for (let f = 0; f < seg.floats; f++) {
        const fx = centerX + (f % 5 - 2) * 0.36;
        const fz = centerZ + (Math.floor(f / 5) - 0.5) * 0.5;
        const ball = new THREE.Mesh(floatGeo, floatMat);
        ball.position.set(fx, -FLOAT_DROP, fz);
        ball.userData = { type: 'raft', id: r.id };
        group.add(ball);
      }
      for (let k = 0; k < seg.ropes; k++) {
        const rx = centerX + (k % 2 - 0.5) * 0.7;
        const rz = centerZ + (Math.floor(k / 2) - 0.5) * 0.7;
        const rope = new THREE.Mesh(ropeGeo, ropeMat);
        rope.position.set(rx, -ROPE_LENGTH / 2, rz);
        rope.userData = { type: 'raft', id: r.id };
        group.add(rope);
        const oy = new THREE.Mesh(oysterGeo, seg.alive ? oysterMat : deadMat);
        const scale = 0.6 + Math.min(1.4, seg.oysterWeight / 100);
        oy.scale.setScalar(scale);
        oy.position.set(rx, -ROPE_LENGTH + 0.1, rz);
        oy.userData = { type: 'raft', id: r.id };
        group.add(oy);
      }
    });

    const cableLine = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0xe8d27a })
    );
    group.add(cableLine);

    const anchors = new THREE.Group();
    const anchorGeo = new THREE.BoxGeometry(0.5, 0.4, 0.5);
    const anchorMat = new THREE.MeshStandardMaterial({ color: 0x55504a });
    for (const c of r.cables) {
      const a = new THREE.Mesh(anchorGeo, anchorMat);
      a.position.set(c.anchorX - r.x, -depthAt(this.bay, r.col, r.row, 6) + 0.3, c.anchorZ - r.z);
      anchors.add(a);
    }
    group.add(anchors);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(RAFT_SIZE * 0.62, 0.09, 8, 48),
      new THREE.MeshBasicMaterial({ color: 0xffd34d, transparent: true, opacity: 0.9 })
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.25;
    ring.visible = false;
    group.add(ring);

    return { group, cableLine, anchors, ring, signature };
  }

  private updateCables(r: RaftState, view: RaftView): void {
    const intact = r.cables.filter((c) => !c.broken);
    const pts: number[] = [];
    const half = RAFT_SIZE / 2;
    for (const c of intact) {
      const corner = c.corner >= 0
        ? new THREE.Vector3(
            (c.corner % 2 === 0 ? -1 : 1) * half,
            0,
            (c.corner < 2 ? -1 : 1) * half
          )
        : new THREE.Vector3(c.anchorX - r.x > 0 ? 1 : -1, 0, 0).multiplyScalar(half * 0.7);
      pts.push(corner.x, corner.y, corner.z, c.anchorX - r.x, -1.2, c.anchorZ - r.z);
    }
    view.cableLine.geometry.dispose();
    view.cableLine.geometry = new THREE.BufferGeometry().setAttribute(
      'position',
      new THREE.Float32BufferAttribute(pts, 3)
    );
    const mat = view.cableLine.material as THREE.LineBasicMaterial;
    mat.color.setHex(intact.length < 4 ? 0xff7a5c : 0xe8d27a);
  }

  updateTyphoon(typhoons: TyphoonState[]): void {
    this.typhoonGroup.clear();
    const tp = typhoons.find((t) => t.phase !== 'passed');
    if (!tp) return;
    const center = this.bayCenter();
    const axis = flowAxis(this.bay);
    const start = new THREE.Vector3(center.x - axis.x * 90, 2.2, center.z - axis.z * 90);
    const targets: THREE.Vector3[] = [];
    tp.candidates.forEach((c, i) => {
      const a = (c.angle * Math.PI) / 180;
      const end = new THREE.Vector3(
        center.x + Math.sin(a) * 40,
        2.2,
        center.z - Math.cos(a) * 40
      );
      targets.push(end);
      if (tp.phase === 'forecast') {
        const curve = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([start, start.clone().lerp(end, 0.5).setY(3.5), end]),
          new THREE.LineDashedMaterial({
            color: i === 1 ? 0xff5a4c : 0xffb04c,
            dashSize: 2,
            gapSize: 1.2,
            transparent: true,
            opacity: 0.85
          })
        );
        curve.computeLineDistances();
        this.typhoonGroup.add(curve);
      }
    });
    if (tp.phase === 'forecast') {
      const coneGeo = new THREE.BufferGeometry();
      const verts: number[] = [start.x, start.y, start.z];
      for (const t of targets) verts.push(t.x, t.y, t.z);
      coneGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      coneGeo.setIndex([0, 1, 2, 0, 2, 3]);
      const cone = new THREE.Mesh(
        coneGeo,
        new THREE.MeshBasicMaterial({ color: 0xff6a5a, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false })
      );
      this.typhoonGroup.add(cone);
    } else {
      const a = (tp.actualTrack * Math.PI) / 180;
      const end = new THREE.Vector3(center.x + Math.sin(a) * 45, 2.4, center.z - Math.cos(a) * 45);
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([start, end]),
        new THREE.LineBasicMaterial({ color: 0xff2a2a, transparent: true, opacity: 0.95 })
      );
      this.typhoonGroup.add(line);
      const marker = new THREE.Mesh(
        new THREE.SphereGeometry(2.2, 16, 12),
        new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.75 })
      );
      marker.position.copy(end);
      this.typhoonGroup.add(marker);
    }
  }

  setWaveAmp(amp: number): void {
    this.waterMat.uniforms.uAmp.value = amp;
  }

  setView(page: 'site' | 'build' | 'live' | 'settle', raft?: RaftState | null): void {
    const center = this.bayCenter();
    raft = raft ?? null;
    if (page === 'live' && raft) {
      this.camTarget.set(raft.x, 0, raft.z);
      this.camPos.set(raft.x + 22, 12, raft.z + 26);
    } else if (page === 'build' && raft) {
      this.camTarget.set(raft.x, 0, raft.z);
      this.camPos.set(raft.x + 16, 26, raft.z + 16);
    } else {
      this.camTarget.copy(center);
      this.camPos.set(center.x + this.bay.cols * 6, this.bay.cols * 7 + 18, center.z + this.bay.rows * 6);
    }
    this.camLerp = 0;
  }

  private onPointerMove(e: PointerEvent, container: HTMLElement): void {
    const rect = container.getBoundingClientRect();
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private pick(): CellHit | null {
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.scene.children, true);
    for (const h of hits) {
      const ud = h.object.userData;
      if (ud?.type === 'raft') return { col: -1, row: -1, raftId: ud.id };
      if (ud?.type === 'cell') return { col: ud.col, row: ud.row };
    }
    return null;
  }

  private onClick(): void {
    this.onPick?.(this.pick());
  }

  updateHover(state: GameState): CellHit | null {
    if (!this.pointerActive) return null;
    const hit = this.pick();
    this.hoverRing.visible = false;
    this.hoverRing.rotation.set(-Math.PI / 2, 0, 0);
    if (hit?.raftId) {
      const r = state.rafts.find((x) => x.id === hit.raftId);
      if (r) {
        this.hoverRing.visible = true;
        this.hoverRing.position.set(r.x, 0.2, r.z);
      }
    } else if (hit && hit.col >= 0) {
      this.hoverRing.visible = true;
      this.hoverRing.position.set((hit.col + 0.5) * CELL_SIZE, 0.2, (hit.row + 0.5) * CELL_SIZE);
    }
    return hit;
  }

  private resize(container: HTMLElement): void {
    this.camera.aspect = container.clientWidth / container.clientHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(container.clientWidth, container.clientHeight);
  }

  render(dt: number, time: number): void {
    this.waterMat.uniforms.uTime.value = time;
    this.camLerp = Math.min(1, this.camLerp + dt * 1.4);
    const k = 1 - Math.pow(0.003, dt) * (1 - this.camLerp);
    this.controls.target.lerp(this.camTarget, k);
    this.camera.position.lerp(this.camPos, k);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  /** 调试:屏幕中心射线命中链 */
  debugCenterPick(): Array<{ distance: number; chain: string }> {
    this.raycaster.setFromCamera(new THREE.Vector2(0, 0), this.camera);
    const hits = this.raycaster.intersectObjects(this.scene.children, true);
    return hits.slice(0, 6).map((h) => {
      let o: THREE.Object3D | null = h.object;
      const parts: string[] = [];
      while (o) {
        const mat = o instanceof THREE.Mesh ? o.material : null;
        const color = mat instanceof THREE.Material && 'color' in mat
          ? '#' + (mat as THREE.MeshBasicMaterial).color.getHexString()
          : '';
        let pts = '';
        if ((o as THREE.Line).isLine && o instanceof THREE.Line) {
          const a = o.geometry.attributes.position;
          pts = ' endpoints:' + Array.from({ length: a.count }, (_, i) =>
            `(${a.getX(i).toFixed(1)},${a.getY(i).toFixed(1)},${a.getZ(i).toFixed(1)})`).join('');
        }
        parts.push(`${o.type}:${(o as THREE.Mesh).geometry?.type ?? ''}${color}${pts}${JSON.stringify(o.userData)}`);
        o = o.parent;
      }
      return { distance: h.distance, chain: parts.join(' <= ') };
    });
  }

  dispose(): void {
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

export function raftLoadPreview(state: GameState, r: RaftState, bay: BayDef, hour: number) {
  const depths = r.segments.map((_, i) => {
    const c = i % RAFT_GRID;
    const rr = Math.floor(i / RAFT_GRID);
    return depthAt(bay, r.col + c - 1.5, r.row + rr - 1.5, hour);
  });
  return evaluateRaft(r, depths);
}
