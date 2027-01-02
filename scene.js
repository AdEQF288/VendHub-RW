import * as THREE from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';

const YELLOW = 0xfcee0a, CYAN = 0x02d7f2, RED = 0xff1f4b, WHITE = 0xf4f4f8, INK = 0x0c0c12;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- Materials and small builders ---------- */
const metal = (color, extra) => new THREE.MeshStandardMaterial({color, roughness: .38, metalness: .25, ...extra});
const glow = color => new THREE.MeshBasicMaterial({color});
const mat = {
  body: metal(INK, {metalness: .6}), inner: metal(0x0a4350, {roughness: .8, metalness: 0}), shelf: metal(0x23303a),
  yellow: metal(YELLOW), red: metal(RED), white: metal(WHITE), dark: metal(0x33334a), silver: metal(0xd5d8e2, {metalness: .8, roughness: .25}),
  cyanGlow: glow(CYAN), yellowGlow: glow(YELLOW), redGlow: glow(RED),
};
function mesh(geometry, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y, z);
  return m;
}
const box = (w, h, d, material, x, y, z) => mesh(new THREE.BoxGeometry(w, h, d), material, x, y, z);
const tube = (top, bottom, h, material, y) => mesh(new THREE.CylinderGeometry(top, bottom, h, 40), material, 0, y);
const group = (...parts) => new THREE.Group().add(...parts);

function frame(w, h, t, material) {
  return group(box(w + t, t, t, material, 0, h / 2), box(w + t, t, t, material, 0, -h / 2),
    box(t, h, t, material, -w / 2), box(t, h, t, material, w / 2));
}
function textPlane(text, w, h, {color = '#f4f4f8', background, size = .62} = {}) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = Math.round(512 * h / w);
  const g = c.getContext('2d');
  if (background) { g.fillStyle = background; g.fillRect(0, 0, c.width, c.height); }
  g.fillStyle = color; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `700 ${c.height * size}px "Chakra Petch", Tahoma, sans-serif`;
  g.fillText(text, c.width / 2, c.height * .54, c.width * .94);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  return mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({map, transparent: !background}));
}
function dispose(object) {
  object.removeFromParent();
  object.traverse(o => { o.geometry?.dispose(); if (o.material?.map) { o.material.map.dispose(); o.material.dispose(); } });
}

/* ---------- Products: each stands on y = 0, about 1 unit tall ---------- */
const products = {
  cola: () => {
    const band = tube(.306, .306, .26, mat.yellow, .5);
    return group(tube(.3, .3, .8, mat.red, .5), tube(.24, .3, .07, mat.silver, .935), tube(.3, .24, .07, mat.silver, .065), band);
  },
  ramen: () => group(tube(.36, .27, .74, mat.white, .37), tube(.352, .3, .4, mat.red, .4), tube(.39, .39, .07, mat.yellow, .77)),
  power: () => {
    const bolt = new THREE.Shape([[.06, .3], [-.16, -.04], [-.02, -.04], [-.07, -.3], [.16, .06], [.02, .06]].map(p => new THREE.Vector2(...p)));
    const face = mesh(new THREE.ExtrudeGeometry(bolt, {depth: .03, bevelEnabled: false}), mat.yellow, 0, .48, .15);
    return group(box(.6, .9, .3, mat.dark, 0, .45), box(.2, .08, .16, mat.silver, 0, .94), face);
  },
  shades: () => {
    const lens = x => { const m = mesh(new THREE.CylinderGeometry(.19, .13, .06, 4, 1), mat.red, x, .42, .16); m.rotation.set(Math.PI / 2, Math.PI / 4, 0); return m; };
    return group(box(.82, .08, .08, mat.yellow, 0, .58, .16), lens(-.2), lens(.2), box(.05, .06, .5, mat.yellow, -.38, .58, -.1), box(.05, .06, .5, mat.yellow, .38, .58, -.1),
      box(.6, .22, .3, mat.dark, 0, .11));
  },
  chip: () => {
    const g = group(box(.56, .56, .14, mat.dark, 0, .5), box(.28, .28, .06, mat.cyanGlow, 0, .5, .08));
    for (const p of [-.17, 0, .17]) g.add(box(.07, .82, .06, mat.yellow, p, .5), box(.82, .07, .06, mat.yellow, 0, .5 + p));
    return g;
  },
};
const product = icon => (products[icon] ?? (() => box(.6, .7, .5, mat.yellow, 0, .35)))();
const plus = material => group(box(.44, .09, .09, material, 0, .52), box(.09, .44, .09, material, 0, .52));

/* ---------- One WebGL context draws every visible view, then copies it to that view's 2D canvas ---------- */
const renderer = new THREE.WebGLRenderer({antialias: true, alpha: true});
renderer.setPixelRatio(1);
renderer.setScissorTest(true);
const environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), .04).texture;
const views = [];
let buffer = {w: 1, h: 1};

function addView(canvas, root, {w, h, d, yaw = 0, pitch = .12, drag = false, sway = .4, fit = 1.08, place = null}) {
  const scene = new THREE.Scene();
  scene.environment = environment;
  scene.environmentIntensity = .75;
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(3, 5, 7);
  scene.add(key, root);
  const view = {canvas, root, scene, camera: new THREE.PerspectiveCamera(26, 1, .1, 100), size: {w, h, d}, base: yaw, pitch, fit, place,
    yaw: calm || place ? yaw : yaw - .9, look: 0, turned: 0, visible: false, dirty: true, animate: null};
  new ResizeObserver(() => { resize(view); }).observe(canvas);
  new IntersectionObserver(([e]) => { view.visible = e.isIntersecting; view.dirty = true; wake(); }).observe(canvas);
  canvas.addEventListener('pointermove', e => {
    if (view.from != null) view.turned = THREE.MathUtils.clamp(view.start + (e.clientX - view.from) * .008, -1.1, 1.1);
    else if (e.pointerType === 'mouse' && !calm) view.look = (e.offsetX / canvas.clientWidth - .5) * sway;
    wake();
  });
  canvas.addEventListener('pointerleave', () => { view.look = 0; wake(); });
  if (drag) {
    canvas.addEventListener('pointerdown', e => { view.from = e.clientX; view.start = view.turned; canvas.setPointerCapture(e.pointerId); });
    for (const end of ['pointerup', 'pointercancel']) canvas.addEventListener(end, () => { view.from = null; });
  }
  views.push(view);
  return view;
}
function resize(view) {
  const {canvas, camera, size} = view, dpr = Math.min(devicePixelRatio, 2);
  canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
  canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width > buffer.w || canvas.height > buffer.h) {
    buffer = {w: Math.max(buffer.w, canvas.width), h: Math.max(buffer.h, canvas.height)};
    renderer.setSize(buffer.w, buffer.h, false);
  }
  camera.aspect = canvas.width / canvas.height;
  if (view.place) {
    view.place(camera);
    camera.updateProjectionMatrix();
    view.dirty = true;
    return wake();
  }
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const away = Math.max(size.h / 2 / tan, (size.w + size.d * .45) / 2 / tan / camera.aspect) * view.fit + size.d / 2;
  camera.position.set(0, Math.sin(view.pitch) * away, Math.cos(view.pitch) * away);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
  view.dirty = true;
  wake();
}
function draw(view) {
  const {canvas} = view, {width: w, height: h} = canvas;
  renderer.setViewport(0, 0, w, h);
  renderer.setScissor(0, 0, w, h);
  renderer.clear();
  renderer.render(view.scene, view.camera);
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, w, h);
  g.drawImage(renderer.domElement, 0, buffer.h - h, w, h, 0, 0, w, h);
}

/* The loop sleeps when nothing moves */
const tweens = new Set();
let running = false, last = 0;
function wake() {
  if (running) return;
  running = true;
  last = performance.now();
  requestAnimationFrame(tick);
}
function damp(from, to, dt, speed = 7) {
  return calm || Math.abs(to - from) < .0008 ? to : THREE.MathUtils.damp(from, to, speed, dt);
}
function tick(now) {
  const dt = Math.min((now - last) / 1000, .05);
  last = now;
  let busy = tweens.size > 0;
  for (const t of tweens) {
    t.at = calm ? 1 : Math.min(1, t.at + dt / t.seconds);
    t.step(t.at);
    t.view.dirty = true;
    if (t.at === 1) tweens.delete(t);
  }
  for (const v of views) {
    if (!v.visible) continue;
    const yaw = damp(v.yaw, v.base + v.look + v.turned, dt);
    const moved = v.animate?.(dt);
    if (yaw !== v.yaw || moved) v.dirty = busy = true;
    v.yaw = v.root.rotation.y = yaw;
    if (v.dirty) { v.dirty = false; draw(v); }
  }
  if (busy) requestAnimationFrame(tick); else running = false;
}
function tween(view, seconds, step) { tweens.add({view, seconds, step, at: 0}); wake(); }

/* ---------- Vending machine ---------- */
const COLS = 4, CELL_W = 1.06, CELL_H = 1.5, DEPTH = 2.1;

function machineModel(slots) {
  const rows = Math.ceil(slots.length / COLS);
  const winW = COLS * CELL_W + .1, winH = rows * CELL_H, W = winW + .6, H = winH + 2.55;
  const winBottom = -H / 2 + 1.5, front = DEPTH / 2;
  const trayX = -.55, trayY = -H / 2 + .72, trayW = 2.7, trayH = .8;
  const root = new THREE.Group();

  const cut = .45, outline = new THREE.Shape([[-W / 2 + cut, H / 2], [-W / 2, H / 2 - cut], [-W / 2, -H / 2], [W / 2 - cut, -H / 2], [W / 2, -H / 2 + cut], [W / 2, H / 2]]
    .map(p => new THREE.Vector2(...p)));
  const hole = (x, y, w, h) => new THREE.Path([[x - w / 2, y - h / 2], [x + w / 2, y - h / 2], [x + w / 2, y + h / 2], [x - w / 2, y + h / 2]].map(p => new THREE.Vector2(...p)));
  outline.holes.push(hole(0, winBottom + winH / 2, winW, winH), hole(trayX, trayY, trayW, trayH));
  root.add(mesh(new THREE.ExtrudeGeometry(outline, {depth: DEPTH, bevelEnabled: false}), mat.body, 0, 0, -front));
  root.add(box(W - .2, H - 1, .05, mat.inner, 0, -.1, -front + .03));

  const windowFrame = frame(winW, winH, .06, mat.cyanGlow);
  windowFrame.position.set(0, winBottom + winH / 2, front);
  const trayFrame = frame(trayW, trayH, .05, mat.yellowGlow);
  trayFrame.position.set(trayX, trayY, front);
  const sign = textPlane('VendHub', 2.5, .62, {color: '#fcee0a', size: .8});
  sign.position.set(0, H / 2 - .52, front + .01);
  root.add(windowFrame, trayFrame, sign);
  for (const side of [-1, 1]) root.add(box(.05, winH, .05, mat.yellowGlow, side * (W / 2 + .01), winBottom + winH / 2, front - .3));

  const pad = group(box(.74, .26, .05, mat.cyanGlow, 0, .3));
  for (let i = 0; i < 9; i++) pad.add(box(.19, .13, .06, mat.dark, (i % 3 - 1) * .27, .02 - Math.floor(i / 3) * .19));
  pad.position.set(W / 2 - .85, trayY + .06, front + .02);
  root.add(pad);

  const light = new THREE.PointLight(0xd8fbff, 14, 7);
  light.position.set(0, winBottom + winH * .8, front + .6);
  root.add(light);

  const cells = slots.map((slot, i) => {
    const cell = new THREE.Group(), row = Math.floor(i / COLS);
    cell.position.set((i % COLS - (COLS - 1) / 2) * CELL_W, winBottom + (rows - 1 - row) * CELL_H, 0);
    cell.add(box(CELL_W, .3, DEPTH - .3, mat.shelf, 0, .15, -.02));
    if (i % COLS) cell.add(box(.03, CELL_H, DEPTH - .5, mat.shelf, -CELL_W / 2, CELL_H / 2, -.1));
    const ring = frame(CELL_W - .08, CELL_H - .08, .07, mat.yellowGlow);
    ring.position.set(0, CELL_H / 2, front - .03);
    const hit = mesh(new THREE.PlaneGeometry(CELL_W, CELL_H), new THREE.MeshBasicMaterial({visible: false}), 0, CELL_H / 2, front);
    hit.userData.id = slot.slot_id;
    cell.add(ring, hit);
    root.add(cell);
    return {id: slot.slot_id, cell, ring, hit, stock: new THREE.Group(), text: null, label: null};
  });
  function update(current, selected) {
    current.forEach((slot, i) => {
      const c = cells[i];
      c.ring.visible = slot === selected;
      const text = `${slot.slot_id} ${{available: '฿' + slot.price, sold_out: 'หมด', vacant: 'ให้เช่า', rented: 'มีผู้เช่า', error: 'ปิดซ่อม'}[slot.status]}`;
      if (text !== c.text) {
        if (c.label) dispose(c.label);
        const color = {available: '#000', error: '#fff'}[slot.status] ?? '#02d7f2', background = {available: '#fcee0a', error: '#c8102e'}[slot.status] ?? '#0c0c12';
        c.label = textPlane(text, CELL_W - .12, .25, {color, background, size: .74});
        c.label.position.set(0, .15, front - .15);
        c.cell.add(c.label);
        c.text = text;
      }
      const shown = slot.status === 'available' ? Math.min(3, slot.stock_count) : 0, state = slot.status + shown;
      if (state !== c.state) {
        dispose(c.stock);
        c.stock = new THREE.Group();
        c.stock.position.set(0, .3, .6);
        for (let n = 0; n < shown; n++) { const p = product(slot.icon); p.position.z = -n * .55; c.stock.add(p); }
        if (slot.status === 'vacant') c.stock.add(plus(mat.cyanGlow));
        if (slot.status === 'error') { const x = plus(mat.redGlow); x.rotation.z = Math.PI / 4; x.position.set(.37, .15, 0); c.stock.add(x); }
        c.cell.add(c.stock);
        c.state = state;
      }
    });
  }
  return {root, cells, update, W, H, front, trayX, trayY};
}

/* A sold item leaves its cell and lands in the tray; t runs from 0 to 1 */
function dropItem(item, cell, {trayX, trayY, front}, t) {
  const from = cell.position, push = THREE.MathUtils.smoothstep(t, 0, .35), fall = Math.max(0, (t - .35) / .65), drop = Math.min(1, fall * fall * 1.5);
  const side = THREE.MathUtils.smoothstep(fall, .3, .8);
  item.position.set(THREE.MathUtils.lerp(from.x, trayX + .42, side), THREE.MathUtils.lerp(from.y + .3, trayY - .1, drop), THREE.MathUtils.lerp(.6, front - .45, push));
  item.rotation.z = side * Math.PI / 2;
}

function createMachine(canvas, slots, onPick) {
  const model = machineModel(slots), {root, cells, W, H} = model;
  const shadow = document.createElement('canvas');
  shadow.width = shadow.height = 128;
  const g = shadow.getContext('2d'), fade = g.createRadialGradient(64, 64, 20, 64, 64, 64);
  fade.addColorStop(0, 'rgba(0,0,0,.6)'); fade.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = fade; g.fillRect(0, 0, 128, 128);
  const floor = mesh(new THREE.PlaneGeometry(W * 1.35, DEPTH * 2), new THREE.MeshBasicMaterial({map: new THREE.CanvasTexture(shadow), transparent: true, depthWrite: false}), 0, -H / 2 - .02);
  floor.rotation.x = -Math.PI / 2;
  root.add(floor);

  const view = addView(canvas, root, {w: W, h: H + .3, d: DEPTH, yaw: -.3, drag: true, fit: 1.02});

  function update(current, selected) {
    model.update(current, selected);
    view.dirty = true;
    wake();
  }

  let dropped = null;
  function vend(slot) {
    if (dropped) dispose(dropped);
    const c = cells.find(x => x.id === slot.slot_id), item = dropped = product(slot.icon);
    item.scale.setScalar(.85);
    root.add(item);
    tween(view, 1.15, t => dropItem(item, c.cell, model, t));
  }

  const ray = new THREE.Raycaster(), at = new THREE.Vector2(), hits = cells.map(c => c.hit);
  function pick(e) {
    at.set(e.offsetX / canvas.clientWidth * 2 - 1, 1 - e.offsetY / canvas.clientHeight * 2);
    ray.setFromCamera(at, view.camera);
    return ray.intersectObjects(hits)[0]?.object.userData.id;
  }
  let down = 0;
  canvas.addEventListener('pointerdown', e => { down = e.clientX; });
  canvas.addEventListener('click', e => { const id = Math.abs(e.clientX - down) < 6 && pick(e); if (id) onPick(id); });
  canvas.addEventListener('pointermove', e => { canvas.style.cursor = view.from != null ? 'grabbing' : pick(e) ? 'pointer' : 'grab'; });
  return {update, vend};
}

/* ---------- Steps: one cell, three moments ---------- */
function createStep(canvas, step, icon) {
  const w = 1.5, h = 1.7, d = 1.2, dark = step === 2 ? mat.body : mat.shelf;
  const root = group(box(w, .1, d, dark, 0, -h / 2), box(w, .1, d, dark, 0, h / 2), box(.1, h, d, dark, -w / 2), box(.1, h, d, dark, w / 2), box(w, h, .05, mat.inner, 0, 0, -d / 2));
  const edge = frame(w, h, .08, step === 2 ? mat.body : mat.cyanGlow);
  edge.position.z = d / 2;
  root.add(edge);
  const content = step ? product(icon) : plus(mat.cyanGlow);
  content.position.set(0, step ? -h / 2 + .05 : -.52, 0);
  if (step === 1) content.scale.setScalar(1.25);
  if (step === 2) { content.position.set(.35, -.75, .95); content.rotation.z = -.35; content.scale.setScalar(1.25); }
  root.add(content);
  addView(canvas, root, {w: w + .3, h: h + .3, d: 1.3, yaw: -.5, pitch: .2, fit: 1});
}

/* ---------- Plans: the rack you rent ---------- */
function createRack(canvas, total, icons) {
  const cols = Math.min(4, total), rows = Math.ceil(total / cols), size = 1, gap = 1.12, root = new THREE.Group();
  const cells = Array.from({length: total}, (_, i) => {
    const cell = new THREE.Group();
    cell.position.set((i % cols - (cols - 1) / 2) * gap, ((rows - 1) / 2 - Math.floor(i / cols)) * gap, 0);
    const shell = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(size, size, size)), new THREE.LineBasicMaterial({color: 0x9a9ab0}));
    const goods = product(icons[i % icons.length]);
    goods.position.set(0, -.43, .1);
    goods.scale.setScalar(.84);
    const wall = .06, side = size / 2 - wall / 2;
    const fill = group(box(size, wall, size, mat.yellow, 0, side), box(size, wall, size, mat.yellow, 0, -side), box(wall, size, size, mat.yellow, side), box(wall, size, size, mat.yellow, -side),
      box(size, size, wall, mat.inner, 0, 0, -side), goods);
    fill.scale.setScalar(.001);
    cell.add(shell, fill);
    root.add(cell);
    return {fill, scale: 0, goal: 0};
  });
  const floor = new THREE.GridHelper(9, 18, CYAN, 0x3c3c4c);
  floor.position.y = -rows * gap / 2 - .02;
  root.add(floor);
  const view = addView(canvas, root, {w: cols * gap, h: rows * gap + .5, d: 1.2, yaw: -.5, pitch: .22, drag: true, fit: 1});
  view.animate = dt => {
    let moving = false;
    cells.forEach((c, i) => {
      const next = damp(c.scale, c.goal, dt, 11 - i * .5);
      if (next !== c.scale) { c.scale = next; c.fill.scale.setScalar(Math.max(.001, next)); moving = true; }
    });
    return moving;
  };
  return n => { cells.forEach((c, i) => { c.goal = i < n ? 1 : 0; }); wake(); };
}

/* ---------- Street: a row of machines in the city at night, and the promo filmed there ---------- */
export const PROMO = {chapters: [0, 6, 11], end: 17.5}; // seconds
function createStreet(canvas, slots, onFrame) {
  let seed = 7;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const windows = ['#fcee0a', '#02d7f2', '#ff1f4b'].map(color => {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#0a0d1c'; g.fillRect(0, 0, 64, 128);
    for (let y = 4; y < 124; y += 8) for (let x = 4; x < 60; x += 8) {
      const lit = rnd();
      g.fillStyle = lit > .9 ? color : lit > .62 ? '#2c3860' : '#131a33';
      g.fillRect(x, y, 5, 4);
    }
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshBasicMaterial({map});
  });
  const world = new THREE.Group();
  const tower = (x, z, w, h) => {
    world.add(box(w, h, w, windows[Math.floor(rnd() * 3)], x, h / 2, z));
    if (rnd() > .5) world.add(box(.08, 1.6, .08, mat.redGlow, x, h + .8, z));
    if (rnd() > .4) world.add(box(w + .05, .1, w + .05, rnd() > .5 ? mat.cyanGlow : mat.yellowGlow, x, h * (.5 + rnd() * .4), z));
  };
  for (let i = 0; i < 15; i++) tower(-32 + i * 4.6 + rnd(), -13 - rnd() * 3, 3 + rnd() * 1.4, 7 + rnd() * 10);
  for (let i = 0; i < 13; i++) tower(-42 + i * 7 + rnd(), -24 - rnd() * 3, 5, 15 + rnd() * 10);
  const signs = [['ราเมน', '#ff1f4b', -11.5, 9], ['ซินธ์โคล่า', '#02d7f2', -3.8, 10.4], ['VendHub', '#fcee0a', 8.2, 9.2], ['อะไหล่', '#02d7f2', 14, 10.8]];
  for (const [text, color, x, y] of signs) {
    const sign = textPlane(text, 4.4, 1.3, {color, background: '#05060f', size: .7}), edge = frame(4.4, 1.3, .1, glow(color));
    sign.position.set(x, y, -9.5);
    edge.position.copy(sign.position);
    world.add(sign, edge);
  }
  let star;
  for (const x of [-9, -3, 3, 9]) {
    const model = machineModel(slots);
    model.update(slots, null);
    model.root.position.set(x, model.H / 2, 0);
    model.root.rotation.y = -x * .035;
    world.add(model.root);
    if (x === 3) star = model;
    // two lights are enough for the whole row
    if (Math.abs(x) > 5) model.root.traverse(o => { if (o.isPointLight) o.visible = false; });
  }
  // wet street: the world again, upside down, under a dark translucent ground
  const mirror = world.clone();
  mirror.scale.y = -1;
  mirror.traverse(o => { if (o.isLight) o.visible = false; });
  const ground = mesh(new THREE.PlaneGeometry(140, 80), new THREE.MeshBasicMaterial({color: 0x05060f, transparent: true, opacity: .8}));
  ground.rotation.x = -Math.PI / 2;
  const kerb = box(60, .06, .12, mat.yellowGlow, 0, .03, 3.4);

  // The promo is a pure function of time, so pausing, replaying and jumping to a chapter all work
  const SELL = 6.6, REFILL = 12.6, sample = slots.find(s => s.status === 'available');
  const spot = Math.max(0, slots.findIndex(s => s.status === 'vacant')), {cell} = star.cells[spot];
  const item = product(sample?.icon);
  item.scale.setScalar(.85);
  star.root.add(item);
  world.updateMatrixWorld(true);
  const point = (x, y) => star.root.localToWorld(new THREE.Vector3(x, y, star.front));
  const slotAt = point(cell.position.x, cell.position.y + CELL_H / 2), trayAt = point(star.trayX, star.trayY + .3);
  const {smoothstep, clamp} = THREE.MathUtils, eye = new THREE.Vector3(), aim = new THREE.Vector3();
  const near = (at, x, y, z, narrow) => [at.clone().add(new THREE.Vector3(x, y, z * (narrow ? 1.45 : 1))), at.clone().add(new THREE.Vector3(0, -z * (narrow ? .14 : .05), 0))];
  const shots = narrow => {
    const far = narrow ? [new THREE.Vector3(3, 3.4, 23), new THREE.Vector3(3, 1.4, 0)] : [new THREE.Vector3(0, 3.4, 24), new THREE.Vector3(0, 4, 0)];
    return [
      [0, new THREE.Vector3(-9, 9, 27), new THREE.Vector3(narrow ? 1 : -1, narrow ? 2 : 4, -2)],
      [3.6, ...near(slotAt, -1.6, .5, 6.4, narrow)], [SELL + .4, ...near(slotAt, -.6, .2, 5.6, narrow)],
      [SELL + 1.7, ...near(trayAt, 1.2, 1, 6.6, narrow)], [PROMO.chapters[2], ...near(trayAt, .4, .8, 6, narrow)],
      [REFILL, ...near(slotAt, 1.6, .6, 6.6, narrow)], [REFILL + 1.6, ...near(slotAt, 1, .4, 6, narrow)],
      [PROMO.end, ...far],
    ];
  };
  let time = calm ? PROMO.end : 0, playing = false;
  function pose(camera) {
    const path = shots(camera.aspect < 1.2), i = Math.max(1, path.findIndex(p => p[0] >= time)), [t0, eye0, aim0] = path[i - 1], [t1, eye1, aim1] = path[i];
    const k = smoothstep(time, t0, t1);
    camera.fov = 34;
    camera.position.copy(eye.lerpVectors(eye0, eye1, k));
    camera.lookAt(aim.lerpVectors(aim0, aim1, k));

    const count = time < 3.8 ? 0 : time < SELL ? 3 : time < 10 ? 2 : time < REFILL ? 1 : 3;
    const rented = {...slots[spot], status: count ? 'available' : 'vacant', icon: sample?.icon, price: sample?.price ?? 0, stock_count: count};
    star.update(slots.map((s, n) => n === spot ? rented : s), time < SELL ? rented : null);
    star.cells[spot].stock.children.forEach((p, n) => {
      if (!count) return;
      const loaded = from => smoothstep(time, from + (2 - n) * .35, from + (2 - n) * .35 + .8);
      const isNew = time < SELL || (time >= REFILL && n < 2), e = isNew ? loaded(time < SELL ? 3.8 : REFILL) : time >= REFILL ? loaded(REFILL) : count === 2 ? smoothstep(time, SELL + .5, SELL + 1) : 1;
      p.position.z = -n * .55 + (1 - e) * (isNew ? 1.2 : time >= REFILL ? 1.1 : -.55);
      p.scale.setScalar(isNew ? Math.max(.001, e) : 1);
    });
    item.visible = time >= SELL && time < REFILL - .6;
    dropItem(item, cell, star, clamp((time - SELL) / 1.4, 0, 1));
  }
  const view = addView(canvas, group(world, mirror, ground, kerb), {w: 1, h: 1, d: 1, sway: 0, place: pose});
  view.animate = dt => {
    if (!playing) return false;
    time = Math.min(PROMO.end, time + dt);
    playing = time < PROMO.end;
    pose(view.camera);
    onFrame(time, playing);
    return true;
  };
  view.scene.background = new THREE.Color(0x05060f);
  view.scene.fog = new THREE.Fog(0x05060f, 28, 66);
  return {
    play(from = time < PROMO.end ? time : 0) { time = from; playing = true; onFrame(time, true); wake(); },
    pause() { playing = false; onFrame(time, false); },
  };
}

/* ---------- Compare: towers whose heights share one scale ---------- */
function createTowers(canvas) {
  const TALL = 4, root = new THREE.Group(), floor = -TALL / 2;
  root.add(box(5, .3, 2.2, mat.body, 0, floor - .15));
  for (const [text, x] of [['หน้าร้าน', -1.2], ['VendHub', 1.2]]) {
    const label = textPlane(text, 1.7, .28, {size: .8});
    label.position.set(x, floor - .15, 1.11);
    root.add(label);
  }
  const block = (material, x) => {
    const b = box(1.5, 1, 1.5, material, 0, .5), g = group(b);
    b.add(new THREE.LineSegments(new THREE.EdgesGeometry(b.geometry), new THREE.LineBasicMaterial({color: 0})));
    g.position.set(x, floor, 0);
    root.add(g);
    return {g, now: 0, goal: 0};
  };
  const rent = block(mat.white, -1.2), wage = block(mat.red, -1.2), plan = block(mat.yellow, 1.2), blocks = [rent, wage, plan];
  const view = addView(canvas, root, {w: 5, h: TALL + .7, d: 2.2, yaw: -.42, pitch: .22, drag: true, fit: 1});
  view.animate = dt => {
    let moving = false;
    for (const b of blocks) {
      const next = damp(b.now, b.goal, dt, 9);
      if (next !== b.now) { b.now = next; moving = true; }
      b.g.visible = b.now > .001;
      b.g.scale.y = Math.max(.001, b.now);
    }
    wage.g.position.y = floor + rent.now;
    return moving;
  };
  return (r, w, p) => {
    const scale = TALL / Math.max(r + w, p);
    rent.goal = r * scale; wage.goal = w * scale; plan.goal = p * scale;
    wake();
  };
}

const fontReady = () => document.fonts.load('700 40px "Chakra Petch"', 'VendHub ฿0 หมด').catch(() => {});

// The shop page needs only the machine
export async function startMachine({slots, onPick}) {
  await fontReady();
  return createMachine(document.getElementById('view-machine'), slots, onPick);
}

export async function start({slots, biggest, icon, onPick, onPromo}) {
  await fontReady();
  const $ = id => document.getElementById(id);
  const machine = createMachine($('view-machine'), slots, onPick);
  document.querySelectorAll('[data-step]').forEach(c => createStep(c, +c.dataset.step, icon));
  const promo = createStreet($('view-street'), slots, onPromo);
  const icons = slots.filter(s => s.icon).map(s => s.icon);
  return {...machine, promo, setPlan: createRack($('view-rack'), biggest, icons.length ? icons : ['']), setCosts: createTowers($('view-towers'))};
}
