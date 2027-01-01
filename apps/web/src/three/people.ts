import {
  CanvasTexture,
  Color,
  Euler,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Vector3 as V3,
  CapsuleGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  TorusGeometry,
  type Vector3,
} from 'three';
import { deskCard, nameTag } from './textures.ts';
import type { Place } from './room.ts';
import { MeshBasicMaterial, PlaneGeometry } from 'three';

export interface PersonInRoom {
  uid: string;
  name: string;
  hand: boolean;
  /** Stable seat number (join order). */
  seat: number;
}

/* Shared geometry: every person reuses the same few meshes. */
const G = {
  torso: new CapsuleGeometry(0.165, 0.3, 6, 14),
  head: new SphereGeometry(0.112, 24, 18),
  hair: new SphereGeometry(0.122, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.68),
  eye: new SphereGeometry(0.014, 10, 8),
  longHair: new CapsuleGeometry(0.1, 0.2, 4, 12),
  neck: new CylinderGeometry(0.045, 0.05, 0.08, 12),
  arm: new CapsuleGeometry(0.045, 0.3, 4, 10),
  leg: new CapsuleGeometry(0.07, 0.72, 4, 10),
};

const SKIN = ['#d9a982', '#c99470', '#b27c58', '#956142', '#74472d'];
const HAIR = ['#1b1410', '#2e1f15', '#4a3020', '#6b4a2f', '#14110e'];
const CLOTHES = ['#2f4858', '#5b3758', '#8a5a34', '#2d5a46', '#9a7a4a', '#3b4a6b', '#7a3434', '#56606e', '#6b7a55', '#c9b89a', '#e7e1d6'];

const mats = new Map<string, MeshStandardMaterial>();
const mat = (color: string, rough = 0.75) => {
  const k = `${color}:${rough}`;
  let m = mats.get(k);
  if (!m) mats.set(k, (m = new MeshStandardMaterial({ color, roughness: rough })));
  return m;
};

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

let glowTex: CanvasTexture | null = null;
function glow() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,214,120,0.95)');
  g.addColorStop(0.35, 'rgba(242,180,76,0.45)');
  g.addColorStop(1, 'rgba(242,180,76,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  glowTex = new CanvasTexture(c);
  glowTex.colorSpace = SRGBColorSpace;
  return glowTex;
}

function label(text: string, accent: boolean, height = 0.15) {
  const { texture, aspect } = nameTag(text, accent);
  const s = new Sprite(new SpriteMaterial({ map: texture, transparent: true, depthWrite: false }));
  s.scale.set(height * aspect, height, 1);
  s.renderOrder = 10;
  return s;
}

function look(uid: string) {
  const h = hash(uid);
  return {
    skin: SKIN[h % SKIN.length],
    hair: HAIR[(h >>> 3) % HAIR.length],
    clothes: CLOTHES[(h >>> 6) % CLOTHES.length],
    longHair: ((h >>> 9) & 1) === 1,
  };
}

/** Two small eyes on the face; `dir` is the way the face looks (−1 = −z). */
function eyes(headY: number, dir: 1 | -1, scale = 1) {
  const g = new Group();
  for (const x of [-0.038, 0.038]) {
    const e = new Mesh(G.eye, mat('#1a1410', 0.4));
    e.position.set(x * scale, headY + 0.012 * scale, dir * 0.1 * scale);
    g.add(e);
  }
  return g;
}

const CARD = new PlaneGeometry(0.34, 0.106);

/** "Ali Raza" → "Ali R." — short enough for a desk card. */
function cardName(full: string) {
  const parts = full.trim().split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0];
}

/**
 * A folded name card on the front of the desk: one face toward the board
 * (the teacher reads it), one toward the student behind.
 */
const cardMats = new Map<string, MeshBasicMaterial>();
function nameCard(name: string): Group {
  const label = cardName(name);
  let mat = cardMats.get(label);
  if (!mat) cardMats.set(label, (mat = new MeshBasicMaterial({ map: deskCard(label) })));
  const g = new Group();
  const front = new Mesh(CARD, mat);
  front.rotation.set(-0.32, Math.PI, 0); // faces the board, leaning back
  front.position.set(0, 0, -0.016);
  const back = new Mesh(CARD, mat);
  back.rotation.set(-0.32, 0, 0);
  back.position.set(0, 0, 0.016);
  g.add(front, back);
  // On the desk top (desk at seat.z − 0.62, top at 0.76 m), near its front edge.
  g.position.set(0.28, 0.76 + 0.05 - 0.47, -0.62 - 0.17);
  return g;
}

/** The same card on the meeting table: in the middle of the place, past the laptop, read from across. */
function tableCard(name: string): Group {
  const g = nameCard(name);
  g.position.set(0, 0.76 + 0.05 - 0.47, -0.84);
  return g;
}

/** A seated student, facing the board (−z). */
function seated(uid: string, hand: boolean): Group {
  const l = look(uid);
  const g = new Group();
  const torso = new Mesh(G.torso, mat(l.clothes));
  torso.scale.set(1.12, 1, 0.72);
  torso.position.set(0, 0.34, 0);
  const neck = new Mesh(G.neck, mat(l.skin, 0.6));
  neck.position.y = 0.66;
  const head = new Mesh(G.head, mat(l.skin, 0.7));
  head.position.y = 0.79;
  const hair = new Mesh(G.hair, mat(l.hair, 0.65));
  hair.position.set(0, 0.805, 0.015);
  hair.rotation.x = 0.42;
  g.add(torso, neck, head, hair, eyes(0.79, -1));
  if (l.longHair) {
    const back = new Mesh(G.longHair, mat(l.hair, 0.9));
    back.position.set(0, 0.68, 0.07);
    back.scale.set(1.1, 1, 0.6);
    g.add(back);
  }
  // Arms resting forward on the desk; the right one goes up for a raised hand.
  const left = new Mesh(G.arm, mat(l.clothes));
  left.position.set(-0.2, 0.36, -0.14);
  left.rotation.x = 1.15;
  g.add(left);
  const right = new Mesh(G.arm, mat(l.clothes));
  if (hand) {
    right.position.set(0.21, 0.82, -0.02);
    right.rotation.z = -0.12;
    const palm = new Mesh(G.head, mat(l.skin, 0.6));
    palm.scale.setScalar(0.42);
    palm.position.set(0.235, 1.03, -0.02);
    const halo = new Sprite(new SpriteMaterial({ map: glow(), transparent: true, depthWrite: false }));
    halo.scale.set(0.5, 0.5, 1);
    halo.position.set(0.235, 1.05, 0);
    g.add(palm, halo);
  } else {
    right.position.set(0.2, 0.36, -0.14);
    right.rotation.x = 1.15;
  }
  g.add(right);
  g.traverse((o) => {
    if ((o as Mesh).isMesh) (o as Mesh).castShadow = true;
  });
  return g;
}

const UP = new V3(0, 1, 0);
/** A limb from one joint to the next. */
function limb(from: [number, number, number], to: [number, number, number], radius: number, m: MeshStandardMaterial) {
  const a = new V3(...from);
  const d = new V3(...to).sub(a);
  const key = `${radius}:${d.length().toFixed(3)}`;
  let geo = limbs.get(key);
  if (!geo) limbs.set(key, (geo = new CapsuleGeometry(radius, d.length(), 4, 10)));
  const mesh = new Mesh(geo, m);
  mesh.position.copy(a).addScaledVector(d, 0.5);
  mesh.quaternion.setFromUnitVectors(UP, d.normalize());
  return mesh;
}
const limbs = new Map<string, CapsuleGeometry>();

const JACKETS = ['#27324a', '#2e3138', '#3d4450', '#4a3b35', '#22403c', '#54323c', '#5c6470'];
const TIES = ['#7a2e36', '#2d4a6e', '#8a6a35', '#3a4d45'];
const SHIRTS = ['#f2f0ea', '#dfe8f2', '#f2f0ea', '#e9dfd3'];
const P = {
  /** Shirt front: a V between the lapels. */
  collar: new CylinderGeometry(0.062, 0.006, 0.2, 18),
  tie: new CylinderGeometry(0.01, 0.017, 0.17, 8),
  mouth: new TorusGeometry(0.026, 0.0035, 6, 14, Math.PI * 0.7),
  ear: new SphereGeometry(0.022, 10, 8),
  nose: new SphereGeometry(0.016, 10, 8),
  cap: new SphereGeometry(0.12, 28, 18, 0, Math.PI * 2, 0, Math.PI * 0.55),
  hand: new SphereGeometry(0.042, 12, 10),
  shoe: new CapsuleGeometry(0.042, 0.13, 4, 8),
};

/**
 * Someone in a meeting, facing the table (−z): business clothes, sitting upright
 * with feet on the floor and hands on the table (or in the lap, in the chairs behind it).
 */
function seatedAtMeeting(uid: string, hand: boolean, atTable: boolean): Group {
  const l = look(uid);
  const h = hash(uid);
  const jacket = mat(JACKETS[(h >>> 11) % JACKETS.length], 0.8);
  const skin = mat(l.skin, 0.65);
  const hair = mat(l.hair, 0.7);
  const trousers = mat('#22252c', 0.85);
  const g = new Group();
  const torso = new Mesh(G.torso, jacket);
  torso.scale.set(1.18, 0.98, 0.74);
  torso.position.set(0, 0.34, 0.02);
  const shirt = new Mesh(P.collar, mat(SHIRTS[(h >>> 15) % SHIRTS.length], 0.8));
  shirt.scale.set(1, 1, 0.42);
  shirt.position.set(0, 0.515, -0.082);
  shirt.rotation.x = 0.14;
  const mouth = new Mesh(P.mouth, mat('#7a4034', 0.7));
  mouth.position.set(0, 0.765, -0.104);
  mouth.rotation.z = Math.PI * 1.15;
  g.add(mouth);
  if (!l.longHair) {
    const tie = new Mesh(P.tie, mat(TIES[(h >>> 18) % TIES.length], 0.6));
    tie.scale.z = 0.5;
    tie.position.set(0, 0.505, -0.108);
    tie.rotation.x = 0.14;
    g.add(tie);
  }
  const neck = new Mesh(G.neck, skin);
  neck.position.y = 0.655;
  const head = new Mesh(G.head, skin);
  head.scale.set(0.94, 1.12, 1);
  head.position.y = 0.79;
  const nose = new Mesh(P.nose, skin);
  nose.position.set(0, 0.783, -0.113);
  const cap = new Mesh(P.cap, hair);
  cap.scale.set(0.97, 1.12, 1.03);
  cap.position.set(0, 0.8, 0.012);
  cap.rotation.x = 0.62;
  g.add(torso, shirt, neck, head, nose, cap, eyes(0.795, -1));
  for (const x of [-0.106, 0.106]) {
    const ear = new Mesh(P.ear, skin);
    ear.scale.set(0.5, 1.2, 0.8);
    ear.position.set(x, 0.785, 0.005);
    g.add(ear);
  }
  if (l.longHair) {
    const back = new Mesh(G.longHair, hair);
    back.position.set(0, 0.69, 0.075);
    back.scale.set(1.12, 1, 0.6);
    g.add(back);
  }
  for (const s of [-1, 1]) {
    const knee: [number, number, number] = [s * 0.11, 0.09, -0.42];
    g.add(limb([s * 0.09, 0.08, -0.02], knee, 0.07, trousers), limb(knee, [s * 0.115, -0.36, -0.44], 0.05, trousers));
    const shoe = new Mesh(P.shoe, mat('#17130f', 0.4));
    shoe.rotation.x = Math.PI / 2;
    shoe.position.set(s * 0.115, -0.425, -0.49);
    g.add(shoe);
    const shoulder: [number, number, number] = [s * 0.19, 0.52, 0.02];
    if (hand && s === 1) {
      g.add(limb(shoulder, [0.27, 0.72, -0.06], 0.046, jacket), limb([0.27, 0.72, -0.06], [0.25, 0.97, -0.08], 0.038, jacket));
      const palm = new Mesh(P.hand, skin);
      palm.scale.set(0.9, 1.35, 0.5);
      palm.position.set(0.248, 1.04, -0.08);
      const halo = new Sprite(new SpriteMaterial({ map: glow(), transparent: true, depthWrite: false }));
      halo.scale.set(0.34, 0.34, 1);
      halo.position.set(0.248, 1.05, -0.06);
      g.add(palm, halo);
      continue;
    }
    const elbow: [number, number, number] = [s * 0.255, 0.3, atTable ? -0.13 : 0];
    const wrist: [number, number, number] = atTable ? [s * 0.13, 0.345, -0.42] : [s * 0.08, 0.2, -0.22];
    g.add(limb(shoulder, elbow, 0.048, jacket), limb(elbow, wrist, 0.038, jacket));
    const palm = new Mesh(P.hand, skin);
    palm.scale.set(1, 0.6, 1.35);
    palm.position.set(wrist[0] * 0.9, wrist[1] - 0.015, wrist[2] - 0.055);
    g.add(palm);
  }
  g.traverse((o) => {
    if ((o as Mesh).isMesh) (o as Mesh).castShadow = true;
  });
  return g;
}

/** The teacher, standing beside the board, facing the class (+z). */
function standing(uid: string): Group {
  const l = look(uid);
  const g = new Group();
  const suit = mat('#34405a', 0.7);
  for (const x of [-0.1, 0.1]) {
    const leg = new Mesh(G.leg, mat('#23262e', 0.8));
    leg.position.set(x, 0.43, 0);
    g.add(leg);
  }
  const torso = new Mesh(G.torso, suit);
  torso.scale.set(1.25, 1.18, 0.78);
  torso.position.y = 1.2;
  const neck = new Mesh(G.neck, mat(l.skin, 0.6));
  neck.position.y = 1.57;
  const head = new Mesh(G.head, mat(l.skin, 0.7));
  head.scale.setScalar(1.05);
  head.position.y = 1.71;
  const hair = new Mesh(G.hair, mat('#1b1410', 0.65));
  hair.scale.setScalar(1.05);
  hair.position.set(0, 1.728, -0.016);
  hair.rotation.x = -0.42;
  // shirt and tie under the jacket
  const shirt = new Mesh(new CapsuleGeometry(0.06, 0.16, 4, 8), mat('#efe9df', 0.8));
  shirt.position.set(0, 1.38, 0.115);
  shirt.scale.set(1, 1, 0.5);
  const tie = new Mesh(new CapsuleGeometry(0.018, 0.16, 4, 8), mat('#7a2e2e', 0.6));
  tie.position.set(0, 1.35, 0.135);
  g.add(torso, neck, head, hair, shirt, tie, eyes(1.71, 1, 1.05));
  const armL = new Mesh(G.arm, suit);
  armL.position.set(-0.25, 1.15, 0);
  armL.rotation.z = 0.12;
  // right arm gestures toward the board
  const armR = new Mesh(G.arm, suit);
  armR.position.set(0.3, 1.3, 0.05);
  armR.rotation.set(-0.3, 0, -1.0);
  g.add(armL, armR);
  g.traverse((o) => {
    if ((o as Mesh).isMesh) (o as Mesh).castShadow = true;
  });
  return g;
}

/** Students nearer the front than this are drawn in full; the rest of a big class as one crowd. */
const DETAILED_SEATS = 48;

/**
 * Students further back in a big class: every one drawn by a handful of shared
 * meshes (one draw call per body part, however many students there are).
 */
class Crowd {
  readonly group = new Group();
  private parts: { mesh: InstancedMesh; local: Matrix4; color: 'clothes' | 'skin' | 'hair' }[] = [];
  private key = '';

  constructor(
    capacity: number,
    /** Business colours for a meeting. */
    private meeting = false,
  ) {
    const part = (geo: THREE_Geo, color: 'clothes' | 'skin' | 'hair', pos: [number, number, number], rot: [number, number, number] = [0, 0, 0], scale: [number, number, number] = [1, 1, 1]) => {
      const mesh = new InstancedMesh(geo, new MeshStandardMaterial({ color: '#ffffff', roughness: color === 'skin' ? 0.7 : 0.75 }), capacity);
      mesh.count = 0;
      mesh.frustumCulled = false;
      const local = new Matrix4().compose(new V3(...pos), new Quaternion().setFromEuler(new Euler(...rot)), new V3(...scale));
      this.parts.push({ mesh, local, color });
      this.group.add(mesh);
    };
    part(G.torso, 'clothes', [0, 0.34, 0], [0, 0, 0], [1.12, 1, 0.72]);
    part(G.head, 'skin', [0, 0.79, 0]);
    part(G.hair, 'hair', [0, 0.805, 0.015], [0.42, 0, 0]);
    part(G.arm, 'clothes', [-0.2, 0.36, -0.14], [1.15, 0, 0]);
    part(G.arm, 'clothes', [0.2, 0.36, -0.14], [1.15, 0, 0]);
  }

  set(people: { uid: string; seat: Place }[]) {
    const key = people.map((p) => `${p.uid}@${p.seat.pos.x},${p.seat.pos.z}`).join('|');
    if (key === this.key) return;
    this.key = key;
    const at = new Matrix4();
    const m = new Matrix4();
    const c = new Color();
    for (const { mesh, local, color } of this.parts) {
      people.forEach((p, i) => {
        at.makeRotationY(p.seat.ry).setPosition(p.seat.pos);
        mesh.setMatrixAt(i, m.multiplyMatrices(at, local));
        mesh.setColorAt(i, c.set(this.meeting && color === 'clothes' ? JACKETS[(hash(p.uid) >>> 11) % JACKETS.length] : look(p.uid)[color]));
      });
      mesh.count = people.length;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }
}
type THREE_Geo = (typeof G)[keyof typeof G];

/**
 * Everyone in the room. Students take seats in join order; the teacher stands
 * at the front. Avatars are rebuilt only when someone's hand changes. In a big
 * class the rows further back are one instanced crowd.
 */
export class PeopleLayer {
  readonly group = new Group();
  private avatars = new Map<string, { g: Group; hand: boolean; name: string }>();
  private teacher: Group | null = null;
  private teacherKey = '';
  showNames = false;
  private crowd: Crowd | null = null;

  constructor(
    private seats: Place[],
    private teacherSpot: Vector3,
    private hostSeat: Place | null = null,
  ) {
    if (seats.length > DETAILED_SEATS) {
      this.crowd = new Crowd(seats.length, hostSeat !== null);
      this.group.add(this.crowd.group);
    }
  }

  setTeacher(name: string | null) {
    const key = name ?? '';
    if (key === this.teacherKey) return;
    this.teacherKey = key;
    if (this.teacher) this.group.remove(this.teacher);
    this.teacher = null;
    if (!name) return;
    // In a meeting the host sits at the table with everyone; a teacher stands at the board.
    const h = this.hostSeat;
    const t = h ? seatedAtMeeting(`teacher:${name}`, false, true) : standing(`teacher:${name}`);
    t.position.copy(h ? h.pos : this.teacherSpot);
    t.rotation.y = h ? h.ry : 0.55;
    if (h) t.add(tableCard(name));
    const tag = label(name, false, 0.17);
    tag.position.set(0, h ? 1.12 : 2.05, 0);
    tag.visible = this.showNames;
    tag.name = 'tag';
    t.add(tag);
    this.teacher = t;
    this.group.add(t);
  }

  update(people: PersonInRoom[], hideUid?: string) {
    const keep = new Set<string>();
    const crowd: { uid: string; seat: Place }[] = [];
    for (const p of people) {
      if (p.uid === hideUid) continue;
      const seat = this.seats[p.seat % this.seats.length];
      if (!seat) continue;
      // Further back in a big class: part of the crowd, unless their hand is up.
      if (this.crowd && p.seat >= DETAILED_SEATS && !p.hand) {
        crowd.push({ uid: p.uid, seat });
        continue;
      }
      keep.add(p.uid);
      const cur = this.avatars.get(p.uid);
      if (cur && cur.hand === p.hand && cur.name === p.name) continue;
      if (cur) this.group.remove(cur.g);
      const meeting = this.hostSeat !== null;
      const g = meeting ? seatedAtMeeting(p.uid, p.hand, Boolean(seat.table)) : seated(p.uid, p.hand);
      // In a meeting only the seats at the table have somewhere to put a card.
      if (!meeting) g.add(nameCard(p.name));
      else if (seat.table) g.add(tableCard(p.name));
      g.position.copy(seat.pos);
      g.rotation.y = seat.ry;
      const tag = label(p.name.split(' ')[0], p.hand);
      tag.position.set(0, p.hand ? 1.32 : 1.08, 0);
      tag.name = 'tag';
      tag.visible = this.showNames;
      g.add(tag);
      this.group.add(g);
      this.avatars.set(p.uid, { g, hand: p.hand, name: p.name });
    }
    for (const [uid, a] of this.avatars) {
      if (!keep.has(uid)) {
        this.group.remove(a.g);
        this.avatars.delete(uid);
      }
    }
    this.crowd?.set(crowd);
  }

  setShowNames(show: boolean) {
    this.showNames = show;
    for (const { g } of this.avatars.values()) {
      const t = g.getObjectByName('tag');
      if (t) t.visible = show;
    }
    const tt = this.teacher?.getObjectByName('tag');
    if (tt) tt.visible = show;
  }
}
