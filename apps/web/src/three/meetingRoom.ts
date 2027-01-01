import {
  BoxGeometry,
  BufferGeometry,
  CircleGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  Euler,
  Group,
  HemisphereLight,
  InstancedMesh,
  LatheGeometry,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  PointLight,
  Quaternion,
  RingGeometry,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  Vector3,
  type Material,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { box, framed, plant, std, tableLayoutFor, type Place, type Room, type TableLayout } from './room.ts';
import * as Paint from './textures.ts';

/**
 * The meeting room: a modern boardroom with a round conference table. It shares
 * nothing visible with the classroom — carpet, walnut slats, a glass wall over the
 * city, a wall display instead of a chalkboard, and executive chairs.
 */
const art = {
  walnut: () => Paint.reuse('oak', Paint.oak, '#6a452c', [1, 1]),
  slats: () => Paint.reuse('walnutSlats', Paint.walnutSlats),
  carpet: () => Paint.reuse('carpet', Paint.carpet),
  skyline: () => Paint.reuse('skyline', Paint.skyline),
  laptop: () => Paint.reuse('laptopScreen', Paint.laptopScreen),
  abstractA: () => Paint.reuse('boardroomArt', Paint.boardroomArt, 3),
  abstractB: () => Paint.reuse('boardroomArt', Paint.boardroomArt, 8),
};

/** Paint the meeting room's surfaces one per idle moment, so the page stays responsive. */
export async function prepareMeetingArt(): Promise<void> {
  const idle = () =>
    new Promise<void>((r) =>
      'requestIdleCallback' in window ? window.requestIdleCallback(() => r(), { timeout: 120 }) : setTimeout(r, 0),
    );
  for (const paint of Object.values(art)) {
    await idle();
    paint();
  }
}

const WALNUT = '#4b3020';
const GRAPHITE = '#24272c';
const BRASS = '#b08d57';

export function buildMeetingRoom(opts: { shadows: boolean; people: number }): Room {
  const t = tableLayoutFor(opts.people);
  const { W, D, H, board: B } = t;
  const g = new Group();

  /* ---------- floor, ceiling, walls ---------- */
  const carpet = art.carpet();
  carpet.repeat.set(W / 2, D / 2);
  const floor = new Mesh(new PlaneGeometry(W, D), std({ map: carpet, roughness: 1 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, 0, D / 2);
  floor.receiveShadow = true;
  g.add(floor);

  const ceiling = new Mesh(new PlaneGeometry(W, D), std({ color: '#f1f0ed', roughness: 1, emissive: '#d8d6d1', emissiveIntensity: 0.4 }));
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.set(0, H, D / 2);
  g.add(ceiling);

  const paint = std({ color: '#d9d6cf', roughness: 0.95 });
  const wall = (w: number, x: number, z: number, ry: number) => {
    const m = new Mesh(new PlaneGeometry(w, H), paint);
    m.position.set(x, H / 2, z);
    m.rotation.y = ry;
    m.receiveShadow = true;
    g.add(m);
  };
  wall(W, 0, 0, 0);
  wall(W, 0, D, Math.PI);
  wall(D, -W / 2, D / 2, Math.PI / 2);
  wall(D, W / 2, D / 2, -Math.PI / 2);
  const graphite = std({ color: GRAPHITE, roughness: 0.45, metalness: 0.5 });
  for (const [len, x, z, ry] of [[W, 0, 0.015, 0], [W, 0, D - 0.015, 0], [D, W / 2 - 0.015, D / 2, Math.PI / 2]] as const) {
    const skirting = box(len, 0.12, 0.03, graphite, x, 0.06, z, false);
    skirting.rotation.y = ry;
    g.add(skirting);
  }

  /* ---------- front: walnut slats, hidden light, the wall display, a low cabinet ---------- */
  const featureW = B.w + 2.6;
  const slats = art.slats();
  slats.repeat.set(featureW / 1.2, 1);
  const feature = new Mesh(new BoxGeometry(featureW, H - 0.1, 0.04), std({ map: slats, roughness: 0.6 }));
  feature.position.set(0, H / 2, 0.02);
  feature.receiveShadow = true;
  g.add(feature);
  const warm = new MeshBasicMaterial({ color: '#ffdfb0', toneMapped: false });
  for (const sx of [-1, 1]) g.add(box(0.035, H - 0.1, 0.035, warm, sx * (featureW / 2 + 0.03), H / 2, 0.03, false));

  const bezel = std({ color: '#0c0d0f', roughness: 0.25, metalness: 0.6 });
  g.add(box(B.w + 0.09, B.h + 0.09, 0.055, bezel, 0, B.y, 0.066));
  const board = new Mesh(new PlaneGeometry(B.w, B.h), new MeshBasicMaterial({ color: '#141a22', toneMapped: false }));
  board.position.set(0, B.y, B.z);
  g.add(board);
  const under = B.y - B.h / 2;
  // Sound bar with the room camera in the middle.
  g.add(box(1.5, 0.09, 0.1, bezel, 0, under - 0.13, 0.09, false));
  const lens = new Mesh(new CylinderGeometry(0.028, 0.028, 0.02, 20), std({ color: '#26436a', roughness: 0.1, metalness: 0.7 }));
  lens.rotation.x = Math.PI / 2;
  lens.position.set(0, under - 0.13, 0.145);
  g.add(lens);

  const walnut = std({ map: art.walnut(), roughness: 0.42 });
  const veneer = std({ color: '#5b3b27', roughness: 0.45 });
  const cabW = Math.min(B.w * 0.8, 5.4);
  g.add(cabinet(cabW, 0.62, veneer, graphite, 0, 0.3, 0));

  /* ---------- left: glass wall over the city ---------- */
  const gh = H - 0.75;
  const sky = art.skyline();
  sky.repeat.set(D / 16, 1);
  const view = new Mesh(new PlaneGeometry(D, gh), new MeshBasicMaterial({ map: sky, toneMapped: false }));
  view.position.set(-W / 2 + 0.02, 0.25 + gh / 2, D / 2);
  view.rotation.y = Math.PI / 2;
  g.add(view);
  const bays = Math.round(D / 2);
  for (let i = 0; i <= bays; i++) g.add(box(0.1, gh, 0.06, graphite, -W / 2 + 0.06, 0.25 + gh / 2, (i * D) / bays, false));
  for (const y of [0.25, 0.25 + gh]) g.add(box(0.14, 0.08, D, graphite, -W / 2 + 0.07, y, D / 2, false));
  g.add(box(0.05, 0.035, D, graphite, -W / 2 + 0.05, 1.15, D / 2, false));

  /* ---------- right: acoustic panels, art, a glass door ---------- */
  const felts = ['#5b6670', '#6d7780', '#4d5862'].map((color) => std({ color, roughness: 1 }));
  const px = W / 2 - 0.03;
  const panelRun = D - 5.4;
  const panels = Math.max(4, Math.round(panelRun / 1.25));
  for (let i = 0; i < panels; i++) {
    const w = panelRun / panels;
    g.add(box(0.05, H - 1.1, w - 0.03, felts[i % 3], px, H / 2 + 0.1, 1.4 + (i + 0.5) * w, false));
  }
  for (const [picture, z] of [[art.abstractA(), 1.4 + panelRun * 0.27], [art.abstractB(), 1.4 + panelRun * 0.73]] as const) {
    const f = framed(picture, 2.3, 1.45, '#1b1c1f', false);
    f.position.set(px - 0.06, 2.35, z);
    f.rotation.y = -Math.PI / 2;
    g.add(f);
  }
  g.add(glassDoor(px, D - 2.4, graphite));

  /* ---------- back: a walnut panel, art, the coffee counter ---------- */
  const backSlats = art.slats();
  backSlats.repeat.set(5, 1);
  const backPanel = new Mesh(new PlaneGeometry(6, H - 0.1), std({ map: backSlats, roughness: 0.6 }));
  backPanel.position.set(0, H / 2, D - 0.02);
  backPanel.rotation.y = Math.PI;
  g.add(backPanel);
  const backArt = framed(art.abstractB(), 2.9, 1.83, BRASS, false);
  backArt.position.set(0, 2.45, D - 0.06);
  backArt.rotation.y = Math.PI;
  g.add(backArt);
  const counter = cabinet(3.6, 0.9, veneer, graphite, 0, D - 0.3, Math.PI);
  const china = std({ color: '#f4f2ee', roughness: 0.3 });
  counter.add(box(0.34, 0.4, 0.3, graphite, 1.3, 1.1, 0));
  for (let i = 0; i < 4; i++) {
    const cup = new Mesh(new CylinderGeometry(0.04, 0.03, 0.08, 16), china);
    cup.position.set(0.5 + i * 0.14, 0.94, 0.02);
    counter.add(cup);
  }
  const jug = new Mesh(new CylinderGeometry(0.06, 0.075, 0.26, 20), std({ color: '#c9ccd0', roughness: 0.2, metalness: 0.9 }));
  jug.position.set(-1.2, 1.03, 0);
  counter.add(jug);
  g.add(counter);

  for (const [x, z, s] of [[-W / 2 + 0.75, 0.75, 1.25], [W / 2 - 0.75, 0.75, 1.25], [-W / 2 + 0.75, D - 0.75, 1.2]] as const) g.add(plant(x, z, s));

  /* ---------- the table, the chairs, and what lies in front of each person ---------- */
  g.add(conferenceTable(t, walnut, graphite));
  const chairs = [...t.places, t.host];
  const atTable = chairs.filter((c) => c.table);
  const each = (geo: BufferGeometry, mat: Material, seats: Place[], shadow = true) => {
    const inst = new InstancedMesh(geo, mat, seats.length);
    const m = new Matrix4();
    seats.forEach(({ pos, ry }, i) => inst.setMatrixAt(i, m.makeRotationY(ry).setPosition(pos.x, 0, pos.z)));
    inst.castShadow = shadow && seats.length <= 65;
    inst.receiveShadow = true;
    g.add(inst);
  };
  const chair = chairGeometry();
  each(chair.leather, std({ color: '#2b2f36', roughness: 0.55 }), chairs);
  each(chair.metal, std({ color: '#aeb2b8', roughness: 0.28, metalness: 0.9 }), chairs);

  const Y = 0.762; // table top
  const pads = atTable.filter((_, i) => i % 2 === 1);
  const laptops = atTable.filter((_, i) => i % 2 === 0);
  each(at(new BoxGeometry(0.21, 0.012, 0.29), -0.06, Y + 0.006, -0.57), std({ color: '#f2efe8', roughness: 0.9 }), pads, false);
  each(at(new BoxGeometry(0.012, 0.01, 0.15), 0.08, Y + 0.008, -0.56), std({ color: '#20242b', roughness: 0.3 }), pads, false);
  const lid = new BoxGeometry(0.33, 0.215, 0.008).translate(0, 0.1075, 0).rotateX(-0.28).translate(-0.05, Y + 0.012, -0.7);
  each(merge([at(new BoxGeometry(0.33, 0.014, 0.23), -0.05, Y + 0.007, -0.585), lid]), std({ color: '#9aa0a8', roughness: 0.35, metalness: 0.75 }), laptops);
  const screen = new PlaneGeometry(0.31, 0.19).translate(0, 0.108, 0.006).rotateX(-0.28).translate(-0.05, Y + 0.012, -0.7);
  each(screen, new MeshBasicMaterial({ map: art.laptop() }), laptops, false);
  each(
    at(new CylinderGeometry(0.032, 0.027, 0.11, 16), 0.2, Y + 0.055, -0.6),
    std({ color: '#dbe9ef', roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.45 }),
    atTable,
    false,
  );

  /* ---------- light ---------- */
  const hemi = new HemisphereLight('#f6f8fb', '#77706a', 1.15);
  g.add(hemi);
  const sun = new DirectionalLight('#fff3e2', 1.7);
  sun.position.set(-9 - (W - 14) / 2, 8 + (H - 4.6), t.cz + 2.5);
  sun.target.position.set(1, 0, t.cz);
  g.add(sun, sun.target);
  if (opts.shadows) {
    sun.castShadow = true;
    const reach = Math.max(9, W / 2 + 1, D / 2 + 1);
    sun.shadow.mapSize.setScalar(2048);
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 30 + reach * 2 });
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.02;
  }
  const big = Math.max(1, D / 16);
  for (const [color, power, y, z] of [
    ['#fff0da', 9 * Math.min(2.4, big * big), H - 0.7, t.cz],
    ['#ffe3bd', 5, H - 0.35, 1.1],
    ['#fff0da', 5 * big, H - 0.5, D - 2.5],
  ] as const) {
    const l = new PointLight(color, power, 14 * big, 1.6);
    l.position.set(0, y, z);
    g.add(l);
  }

  // A ring of light over the table, its shape repeated in the ceiling.
  const lit = new MeshBasicMaterial({ color: '#fff7ea', toneMapped: false });
  const ringR = Math.min(Math.max(1.25, t.r * 0.85), W / 2 - 1.2);
  const halo = new Mesh(new TorusGeometry(ringR, 0.035, 10, 96), lit);
  halo.rotation.x = Math.PI / 2;
  halo.position.set(0, H - 0.28, t.cz);
  g.add(halo);
  const fitting = new Mesh(new CylinderGeometry(ringR + 0.04, ringR + 0.04, 0.09, 96, 1, true), std({ color: BRASS, roughness: 0.35, metalness: 0.8, side: DoubleSide }));
  fitting.position.set(0, H - 0.22, t.cz);
  g.add(fitting);
  const spot = new CircleGeometry(0.09, 20);
  const rows = Math.max(4, Math.round(D / 3));
  const spots = new InstancedMesh(spot, lit, rows * 4);
  const m = new Matrix4();
  for (let i = 0; i < rows; i++) {
    [-0.4, -0.25, 0.25, 0.4].forEach((f, k) => {
      m.makeRotationX(Math.PI / 2).setPosition(f * W, H - 0.008, 1.2 + (i * (D - 2.4)) / (rows - 1));
      spots.setMatrixAt(i * 4 + k, m);
    });
  }
  g.add(spots);

  return {
    group: g,
    board,
    seats: t.places,
    hostSeat: t.host,
    middle: t.cz,
    teacherSpot: new Vector3(-B.w / 2 - 0.75, 0, 1.35),
    tickClock: () => {},
    sun,
    dims: { W, D, H, board: B },
    table: { cz: t.cz, outer: Math.max(...chairs.map((c) => Math.hypot(c.pos.x, c.pos.z - t.cz))) },
  };
}

/* ---------- furniture ---------- */

const at = <G extends BufferGeometry>(geo: G, x: number, y: number, z: number) => geo.translate(x, y, z) as G;
const merge = (parts: BufferGeometry[]) => mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)))!;

/** An executive chair, facing −z: padded seat, high curved back, arms, and a five-star base on castors. */
function chairGeometry() {
  const back = new RoundedBoxGeometry(0.5, 0.68, 0.085, 4, 0.04);
  // Curve it around the sitter.
  const p = back.attributes.position;
  for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) - 0.9 * p.getX(i) ** 2);
  back.computeVertexNormals();
  const leather = merge([
    at(new RoundedBoxGeometry(0.54, 0.1, 0.5, 4, 0.045), 0, 0.45, 0),
    at(back.rotateX(0.1), 0, 0.86, 0.27),
    at(new RoundedBoxGeometry(0.07, 0.035, 0.3, 3, 0.016), -0.31, 0.655, 0.02),
    at(new RoundedBoxGeometry(0.07, 0.035, 0.3, 3, 0.016), 0.31, 0.655, 0.02),
  ]);
  const metal: BufferGeometry[] = [
    at(new CylinderGeometry(0.028, 0.034, 0.3, 14), 0, 0.26, 0),
    at(new BoxGeometry(0.3, 0.03, 0.26), 0, 0.39, 0),
  ];
  for (const x of [-0.31, 0.31]) metal.push(at(new BoxGeometry(0.022, 0.24, 0.035), x, 0.53, 0.04), at(new BoxGeometry(0.1, 0.02, 0.035), x * 0.86, 0.42, 0.04));
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    metal.push(new BoxGeometry(0.045, 0.028, 0.31).translate(0, 0.095, 0.155).rotateY(a));
    metal.push(new SphereGeometry(0.03, 10, 8).translate(0, 0.03, 0.3).rotateY(a));
  }
  return { leather, metal: merge(metal) };
}

/** The round conference table: one solid top for a small group, a ring with planting inside for a big one. */
function conferenceTable(t: TableLayout, walnut: MeshStandardMaterial, graphite: MeshStandardMaterial): Group {
  const g = new Group();
  const { r } = t;
  const open = r > 2.1;
  const hole = open ? r - 1 : 0;
  const seg = 128;
  const flat = (geo: BufferGeometry, mat: Material, y: number) => {
    const m = new Mesh(geo, mat);
    m.rotation.x = -Math.PI / 2;
    m.position.y = y;
    m.receiveShadow = true;
    g.add(m);
    return m;
  };
  const turned = (profile: [number, number][], mat: Material) => {
    const m = new Mesh(new LatheGeometry(profile.map(([x, y]) => new Vector2(x, y)), seg), mat);
    m.castShadow = m.receiveShadow = true;
    g.add(m);
  };
  // A paler round rug under the whole group.
  flat(new CircleGeometry(r + 1.15, seg), std({ color: '#8f9398', roughness: 1 }), 0.006);
  flat(new RingGeometry(r + 1.02, r + 1.07, seg), std({ color: '#5d646c', roughness: 1 }), 0.009);

  const edge = std({ color: WALNUT, roughness: 0.38, side: DoubleSide });
  flat(open ? new RingGeometry(hole + 0.015, r - 0.015, seg) : new CircleGeometry(r - 0.015, seg), walnut, 0.762).castShadow = true;
  // A soft rounded edge, thinner underneath.
  turned([[r - 0.015, 0.762], [r - 0.004, 0.758], [r, 0.745], [r - 0.01, 0.725], [r - 0.07, 0.705], [r - 0.3, 0.7]], edge);
  const brass = std({ color: BRASS, roughness: 0.3, metalness: 0.85 });
  if (open) {
    turned([[hole + 0.015, 0.762], [hole, 0.75], [hole, 0.71], [hole + 0.2, 0.7]], edge);
    flat(new RingGeometry(hole + 0.1, hole + 0.115, seg), brass, 0.7635);
    // A continuous panel carries the ring, set back so there is room for knees.
    turned([[hole + 0.16, 0.7], [hole + 0.16, 0.05]], std({ color: WALNUT, roughness: 0.5, side: DoubleSide }));
    turned([[hole + 0.17, 0.05], [hole + 0.17, 0]], std({ color: GRAPHITE, roughness: 0.4, metalness: 0.5, side: DoubleSide }));
    // Low greenery fills the middle: never in the way of a face across the table.
    const bed = Math.min(1.9, hole - 0.32);
    turned([[bed, 0], [bed, 0.5], [bed - 0.05, 0.5], [bed - 0.05, 0.44]], std({ color: '#d8d4cb', roughness: 0.6, side: DoubleSide }));
    flat(new CircleGeometry(bed - 0.04, 64), std({ color: '#263a24', roughness: 1 }), 0.45);
    g.add(greenery(bed - 0.14));
  } else {
    flat(new RingGeometry(0.4, 0.412, 96), brass, 0.7635);
    turned([[0.5, 0], [0.5, 0.03], [0.2, 0.07], [0.15, 0.3], [0.17, 0.55], [0.5, 0.7]], graphite);
    // Conference phone in the middle.
    const phone = new Mesh(new CylinderGeometry(0.1, 0.15, 0.045, 36), std({ color: '#17191c', roughness: 0.4 }));
    phone.position.y = 0.785;
    phone.castShadow = true;
    g.add(phone);
    const led = flat(new RingGeometry(0.07, 0.078, 36), new MeshBasicMaterial({ color: '#58d08b' }), 0.809);
    led.receiveShadow = false;
  }
  g.position.set(0, 0, t.cz);
  return g;
}

/** A bed of low leafy plants, `r` metres across the middle. */
function greenery(r: number): InstancedMesh {
  const n = Math.min(2600, Math.round(620 * r * r));
  const leaf = new SphereGeometry(1, 6, 5).scale(0.034, 0.008, 0.095).translate(0, 0, 0.07);
  const inst = new InstancedMesh(leaf, std({ color: '#ffffff', roughness: 0.65 }), n);
  const greens = ['#3f6b3c', '#4f7f47', '#2f5632', '#6a9556', '#39603a'].map((c) => new Color(c));
  const m = new Matrix4();
  const q = new Quaternion();
  const e = new Euler();
  const pos = new Vector3();
  const size = new Vector3();
  let seed = 11;
  const rand = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  for (let i = 0; i < n; i++) {
    // Evenly scattered (golden angle), turned and tipped differently each time.
    const a = i * 2.39996;
    const d = r * Math.sqrt((i + 0.5) / n);
    const lift = rand();
    pos.set(Math.sin(a) * d, 0.48 + lift * 0.17 * (1 - 0.4 * (d / r) ** 4), Math.cos(a) * d);
    q.setFromEuler(e.set(-0.9 + rand() * 0.8, rand() * Math.PI * 2, 0, 'YXZ'));
    m.compose(pos, q, size.setScalar(0.8 + rand() * 0.7));
    inst.setMatrixAt(i, m);
    inst.setColorAt(i, greens[(i * 13) % greens.length]);
  }
  inst.receiveShadow = true;
  return inst;
}

/** A low walnut cabinet against a wall; `ry` turns its doors into the room. */
function cabinet(w: number, h: number, walnut: MeshStandardMaterial, trim: MeshStandardMaterial, x: number, z: number, ry: number): Group {
  const g = new Group();
  g.add(box(w, h - 0.12, 0.44, walnut, 0, h / 2 + 0.03, 0), box(w - 0.2, 0.09, 0.36, trim, 0, 0.045, 0, false), box(w + 0.04, 0.03, 0.47, trim, 0, h - 0.01, 0));
  const doors = Math.round(w / 0.9);
  for (let i = 1; i < doors; i++) g.add(box(0.008, h - 0.15, 0.006, trim, -w / 2 + (i * w) / doors, h / 2 + 0.03, 0.222, false));
  g.position.set(x, 0, z);
  g.rotation.y = ry;
  return g;
}

/** Frosted glass door in a dark frame, on the right wall. */
function glassDoor(x: number, z: number, frame: MeshStandardMaterial): Group {
  const g = new Group();
  const w = 1.15, h = 2.35;
  g.add(box(w, h, 0.03, std({ color: '#c3d3da', roughness: 0.25, metalness: 0.1, emissive: '#8fa3ac', emissiveIntensity: 0.25 }), 0, h / 2, 0, false));
  for (const sx of [-1, 1]) g.add(box(0.07, h + 0.07, 0.08, frame, sx * (w / 2 + 0.03), h / 2, 0, false));
  g.add(box(w + 0.13, 0.07, 0.08, frame, 0, h + 0.03, 0, false));
  g.add(box(0.025, 0.7, 0.05, std({ color: BRASS, roughness: 0.3, metalness: 0.85 }), -w / 2 + 0.14, 1.1, 0.05, false));
  g.position.set(x, 0, z);
  g.rotation.y = -Math.PI / 2;
  return g;
}

