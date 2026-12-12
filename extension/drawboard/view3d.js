import * as THREE from '../vendor/three/three.js';
import { LAMPS_MOST, alongDepth, litLamps } from './scene.js';

/**
 * The drawboard's 3D canvas (D622): parts, each a surface with a picture on
 * it, under one sun and up to eight lamps; a camera turned by hand. What the
 * parts are is `three-d.js`'s business. Loaded only when 3D is opened, with
 * Three.js.
 */

const VERTEX = `
  attribute vec2 place;
  attribute float own;
  uniform float pointSize;
  varying vec2 vUv;
  varying vec2 vPlace;
  varying vec3 vFace;
  varying vec3 vAt;
  varying float vOwn;
  void main() {
    vUv = uv;
    vPlace = place;
    vFace = mat3(modelMatrix) * normal;
    vOwn = own;
    vec4 at = modelMatrix * vec4(position, 1.0);
    vAt = at.xyz;
    gl_Position = projectionMatrix * viewMatrix * at;
    gl_PointSize = pointSize;
  }
`;
// `turn`: how far a normal map's picture is turned on the board. `own`: 1 where the surface's own facing is used.
const FRAGMENT = `
  uniform sampler2D picture;
  uniform sampler2D faces;
  uniform sampler2D other;
  uniform bool hasFaces;
  uniform bool hasOther;
  uniform bool asOther;
  uniform mat2 turn;
  uniform float opacity;
  uniform float mark;
  uniform float relight;
  uniform float sun;
  uniform vec3 sunAt;
  uniform int lamps;
  uniform vec3 lampAt[${LAMPS_MOST}];
  uniform vec3 lampColour[${LAMPS_MOST}];
  // Each lamp's own (D640): how far its light goes, as many times as the scene's; how much of the Shadows it casts.
  uniform float lampReach[${LAMPS_MOST}];
  uniform float lampShade[${LAMPS_MOST}];
  // Shadows (D628): how far off everything is from the front, and what takes a place there.
  uniform bool casting;
  uniform sampler2D front;
  uniform vec2 frontBy;
  uniform float shade;
  uniform float softly;
  uniform float far;
  // How far a lamp's light goes, as the scene is deep (D638): 1 where its middle is 2 off.
  uniform float reach;
  varying vec2 vUv;
  varying vec2 vPlace;
  varying vec3 vFace;
  varying vec3 vAt;
  varying float vOwn;
  vec3 toLight(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
  vec3 toScreen(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
  // Too bright goes to white slowly, not at once.
  vec3 soft(vec3 c) { return mix(c, 0.8 + 0.2 * (1.0 - exp((0.8 - c) / 0.2)), step(0.8, c)); }
  // How much of a light reaches a place, along the way to it: less where that
  // goes behind what is nearer the front, not so far behind that it is past it.
  float reached(vec3 at, vec3 way) {
    float far = length(way);
    float from = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float most = 0.0;
    for (int i = 0; i < 28; i += 1) {
      float t = (float(i) + 0.35 + 0.65 * from) / 28.0;
      t *= t;
      vec3 p = at + way * t;
      if (p.z > -0.05) break;
      vec2 uv = p.xy / -p.z * frontBy * 0.5 + 0.5;
      if (any(greaterThan(abs(uv - 0.5), vec2(0.5)))) break;
      float d = texture2D(front, uv).r;
      if (d <= 0.0) continue;
      float behind = -p.z - d;
      float least = 0.012 * d;
      float edge = 0.012 * d + (0.02 + 0.5 * softly) * t * far;
      most = max(most, smoothstep(least, least + edge, behind) * (1.0 - smoothstep(0.2 * d, 0.6 * d, behind)));
    }
    return 1.0 - most;
  }
  void main() {
    // Past the picture's edge there is none of it.
    if (any(greaterThan(abs(vUv - 0.5), vec2(0.5001)))) discard;
    vec4 p = texture2D(picture, vUv);
    if (p.a * opacity < 0.02) discard;
    if (casting) {
      if (p.a < 0.5) discard;
      gl_FragColor = vec4(-vAt.z, 0.0, 0.0, 1.0);
      return;
    }
    // Which part it is, instead of how it looks: for what is in front of what.
    if (mark > 0.0) {
      if (p.a < 0.5) discard;
      gl_FragColor = vec4(mark, 0.0, 0.0, 1.0);
      return;
    }
    // Kept multiplied by its opacity, so an edge does not darken between pixels.
    vec3 c = p.rgb / p.a;
    float alpha = p.a * opacity;
    if (asOther) {
      gl_FragColor = vec4(hasOther ? texture2D(other, vPlace).rgb : vec3(dot(c, vec3(0.1, 0.2, 0.03))), alpha);
      return;
    }
    if (relight + sun + shade > 0.0 || lamps > 0) {
      vec3 face = normalize(vFace);
      if (hasFaces && vOwn < 0.5) {
        vec3 m = texture2D(faces, vPlace).rgb;
        face = normalize(vec3(turn * vec2(1.0 - 2.0 * m.r, 2.0 * m.g - 1.0), 2.0 * m.b - 1.0));
      }
      // What is farthest off, the sky, takes none.
      float dark = shade * (1.0 - smoothstep(0.7 * far, 0.9 * far, -vAt.z));
      float sunned = dark > 0.0 ? reached(vAt, sunAt * -vAt.z * 0.6) : 1.0;
      // The picture's own light is dimmed there too, so it shows with no sun but the one painted.
      vec3 light = vec3(1.0 - 0.88 * relight) * (1.0 - 0.72 * dark * (1.0 - sunned));
      light += vec3(1.0, 0.97, 0.9) * sun * 1.6 * max(dot(face, sunAt), 0.0) * mix(1.0, sunned, dark);
      for (int i = 0; i < ${LAMPS_MOST}; i += 1) {
        if (i >= lamps) break;
        vec3 way = lampAt[i] - vAt;
        float d2 = dot(way, way);
        float r = reach * lampReach[i];
        float there = dark * lampShade[i] > 0.0 ? mix(1.0, reached(vAt, way), dark * lampShade[i]) : 1.0;
        light += there * lampColour[i] * (0.08 + 0.92 * max(dot(face, way / sqrt(d2 + 1e-6)), 0.0)) * 3.2 / (1.0 + 1.2 * d2 / (r * r));
      }
      c = toScreen(soft(toLight(c) * light));
    }
    gl_FragColor = vec4(c, alpha);
  }
`;

const FLY = { w: [0, 0, -1], s: [0, 0, 1], a: [-1, 0, 0], d: [1, 0, 0], q: [0, -1, 0], e: [0, 1, 0] };
/** A pointer moved less than this has tapped. */
const TAP = 6;

/**
 * The canvas, in `host`. `onTap(hits)`: what a tap fell on, nearest first,
 * `[{ id, uv }]`, and the lamp there, if one is. `onView(view)`: the camera
 * was moved by hand, to there. `onHandle(what, at)`: the handles' 'start',
 * 'move' to a place, and 'end'. `onSlow()`: it cannot keep up. Throws when the
 * browser has no WebGL2.
 */
export function createView(host, { onTap, onView, onHandle, onSlow }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setClearColor(0x000000, 0);
  const canvas = renderer.domElement;
  canvas.className = 'solid-canvas';
  host.append(canvas);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1, 0.02, 2000);
  const controls = new THREE.OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.rotateSpeed = 0.5;
  controls.minDistance = 0.05;

  const shared = {
    pointSize: { value: 2 },
    asOther: { value: false },
    relight: { value: 0 },
    sun: { value: 0 },
    sunAt: { value: new THREE.Vector3(0, 0, 1) },
    lamps: { value: 0 },
    lampAt: { value: Array.from({ length: LAMPS_MOST }, () => new THREE.Vector3()) },
    lampColour: { value: Array.from({ length: LAMPS_MOST }, () => new THREE.Vector3()) },
    lampReach: { value: Array.from({ length: LAMPS_MOST }, () => 1) },
    lampShade: { value: Array.from({ length: LAMPS_MOST }, () => 1) },
    casting: { value: false },
    front: { value: null },
    frontBy: { value: new THREE.Vector2(1, 1) },
    shade: { value: 0 },
    softly: { value: 0.4 },
    far: { value: 4 },
    reach: { value: 1 },
  };
  const blank = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  blank.needsUpdate = true;

  let dirty = true;
  let swaying = false;
  let held = false;
  let as = 'surface';
  /** What is in front of what may be other than it was: shadows are worked out again. */
  let moved = true;
  const redraw = () => { dirty = true; };

  /* ---------- the parts ---------- */

  const parts = new Map();

  /** A picture as a texture, the one it was while it has not changed. */
  function textured(had, source, key, { multiply = false } = {}) {
    if (had?.userData.key === key) return had;
    had?.dispose();
    if (!source) return null;
    const t = new THREE.Texture(source);
    t.flipY = false;
    t.generateMipmaps = false;
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.colorSpace = THREE.NoColorSpace;
    t.premultiplyAlpha = multiply;
    t.userData.key = key;
    t.needsUpdate = true;
    return t;
  }

  function partOf(id) {
    if (parts.has(id)) return parts.get(id);
    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      side: THREE.DoubleSide,
      uniforms: {
        ...shared,
        picture: { value: blank }, faces: { value: blank }, other: { value: blank },
        hasFaces: { value: false }, hasOther: { value: false }, turn: { value: [1, 0, 0, 1] }, opacity: { value: 1 }, mark: { value: 0 },
      },
    });
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    mesh.userData.id = id;
    const points = new THREE.Points(new THREE.BufferGeometry(), material);
    const box = new THREE.Group();
    box.matrixAutoUpdate = false;
    box.add(mesh, points);
    // Moved as it is dragged, before it is so on the board.
    const pushed = new THREE.Group();
    pushed.matrixAutoUpdate = false;
    pushed.add(box);
    scene.add(pushed);
    const part = { id, pushed, box, mesh, points, material, textures: {}, shapeKey: null };
    parts.set(id, part);
    return part;
  }

  /**
   * A part, made or changed. `shape`: `{ key, make() }`, made again when the
   * key is another, `make` answering `{ position, normal, uv, place, own,
   * index }`. `picture`, `faces` and `other`: `{ key, source }` or null.
   * `matrix`: where it stands, sixteen numbers, columns first. `order`: those
   * drawn first are farther.
   */
  function put(id, { shape, picture, faces = null, other = null, turn = 0, opacity = 1, matrix = null, order = 0 }) {
    const part = partOf(id);
    if (part.shapeKey !== shape.key) {
      const made = shape.make();
      part.mesh.geometry.dispose();
      part.points.geometry.dispose();
      const g = new THREE.BufferGeometry();
      for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2], ['place', 2], ['own', 1]]) g.setAttribute(name, new THREE.BufferAttribute(made[name], size));
      const bare = new THREE.BufferGeometry();
      for (const name of Object.keys(g.attributes)) bare.setAttribute(name, g.attributes[name]);
      g.setIndex(new THREE.BufferAttribute(made.index, 1));
      part.mesh.geometry = g;
      part.points.geometry = bare;
      part.shapeKey = shape.key;
    }
    const u = part.material.uniforms;
    for (const [name, it, multiply] of [['picture', picture, true], ['faces', faces, false], ['other', other, false]]) {
      part.textures[name] = textured(part.textures[name], it?.source, it?.key, { multiply });
      u[name].value = part.textures[name] ?? blank;
    }
    u.hasFaces.value = Boolean(faces);
    u.hasOther.value = Boolean(other);
    const r = (turn * Math.PI) / 180;
    u.turn.value = [Math.cos(r), -Math.sin(r), Math.sin(r), Math.cos(r)];
    u.opacity.value = opacity;
    if (matrix) part.box.matrix.fromArray(matrix);
    else part.box.matrix.identity();
    part.mesh.renderOrder = order;
    part.points.renderOrder = order;
    part.pushed.matrix.identity();
    part.pushed.matrixWorldNeedsUpdate = true;
    part.mesh.visible = as === 'surface';
    part.points.visible = as === 'points';
    moved = true;
    redraw();
  }

  /** A part moved by a matrix from where it stands, until it is next put; null for back there. */
  function push(id, matrix) {
    const part = parts.get(id);
    if (!part) return;
    if (matrix) part.pushed.matrix.fromArray(matrix);
    else part.pushed.matrix.identity();
    part.pushed.matrixWorldNeedsUpdate = true;
    moved = true;
    redraw();
  }

  function drop(id) {
    const part = parts.get(id);
    if (!part) return;
    parts.delete(id);
    scene.remove(part.pushed);
    part.mesh.geometry.dispose();
    part.points.geometry.dispose();
    for (const t of Object.values(part.textures)) t?.dispose();
    part.material.dispose();
    moved = true;
    redraw();
  }

  /* ---------- how it is seen ---------- */

  let frame = { aspect: 1, fov: 60, middle: 1.8, far: 4 };
  /** The camera's own angle, so a whole board of `aspect` is seen in a canvas of `shape`, with a little round it. */
  const seen = (shape, room = 1.06) => {
    const half = Math.tan((frame.fov * Math.PI) / 360) * Math.max(1, frame.aspect / shape) * room;
    return (Math.atan(half) * 360) / Math.PI;
  };
  function fit() {
    const w = host.clientWidth || 1;
    const h = host.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.fov = seen(w / h);
    camera.updateProjectionMatrix();
    redraw();
  }
  const watcher = new ResizeObserver(fit);
  watcher.observe(host);

  /** The board's shape, the field of view, and how far off what it turns about is. */
  function setFrame(next) {
    frame = { ...frame, ...next };
    shared.far.value = frame.far;
    shared.reach.value = Math.max(0.05, (frame.middle ?? 2) / 2);
    moved = true;
    fit();
  }
  /** The camera, where it was left; or in front of it all. */
  function look(view = null) {
    camera.position.fromArray(view?.from ?? [0, 0, 0]);
    controls.target.fromArray(view?.to ?? [0, 0, -frame.middle]);
    camera.lookAt(controls.target);
    controls.update();
    panned.copy(controls.target);
    redraw();
  }
  let was = null;
  controls.addEventListener('start', () => {
    held = true;
    was = camera.position.clone().sub(controls.target);
  });
  controls.addEventListener('end', () => {
    held = false;
    // A tap moves nothing, nor a handle dragged.
    const now = camera.position.clone().sub(controls.target);
    if (!was || now.distanceTo(was) > 1e-5 || panned.distanceTo(controls.target) > 1e-5) told();
  });
  const panned = new THREE.Vector3();
  const told = () => {
    panned.copy(controls.target);
    onView({ from: camera.position.toArray(), to: controls.target.toArray() });
  };

  /** The scene's settings that are only how it is drawn. */
  function setLook({ show, as: how, point, sway, relight, sun, angle, shade = 0, soft = 0.4, lamps = [] }) {
    if (as !== how) moved = true;
    as = how;
    for (const part of parts.values()) {
      part.mesh.visible = as === 'surface';
      part.points.visible = as === 'points';
    }
    shared.asOther.value = show !== 'colour';
    shared.pointSize.value = point * renderer.getPixelRatio();
    shared.relight.value = relight;
    shared.sun.value = sun;
    shared.shade.value = show === 'colour' ? shade : 0;
    shared.softly.value = soft;
    const r = (angle * Math.PI) / 180;
    shared.sunAt.value.set(Math.sin(r) * 0.95, 0.5, Math.cos(r) * 0.8 + 0.15).normalize();
    // A hidden lamp gives no light (D640).
    const lit = litLamps(lamps).slice(0, LAMPS_MOST);
    shared.lamps.value = lit.length;
    lit.forEach((l, i) => {
      shared.lampAt.value[i].fromArray(l.at);
      const c = new THREE.Color(l.color).multiplyScalar(l.power);
      shared.lampColour.value[i].set(c.r, c.g, c.b);
      shared.lampReach.value[i] = l.reach ?? 1;
      shared.lampShade.value[i] = l.shade ?? 1;
    });
    swaying = sway;
    redraw();
  }

  /* ---------- lamps and handles ---------- */

  const touch = window.matchMedia('(pointer: coarse)').matches;
  const ball = new THREE.SphereGeometry(1, 24, 16);
  const marks = new Map();
  /** The lamps, each a ball of one size on the screen, seen faintly through what is in front of it; a hidden one, none. */
  function setLamps(all, chosen = null) {
    const lamps = litLamps(all);
    for (const [id, mark] of marks) {
      if (lamps.some((l) => l.id === id)) continue;
      scene.remove(mark);
      for (const part of mark.children) part.material.dispose();
      marks.delete(id);
    }
    for (const l of lamps) {
      let mark = marks.get(l.id);
      if (!mark) {
        mark = new THREE.Group();
        const some = (color, size, opacity, depthTest, order) => {
          const part = new THREE.Mesh(ball, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest, depthWrite: false }));
          part.scale.setScalar(size);
          part.renderOrder = order;
          mark.add(part);
        };
        some(0xffffff, 1.25, 0.25, false, 10_000);
        some(0xffffff, 1.2, 1, true, 10_001);
        some(0xffffff, 1, 1, true, 10_002);
        marks.set(l.id, mark);
        scene.add(mark);
      }
      mark.position.fromArray(l.at);
      // The very colour picked, as the canvas keeps it.
      mark.children[2].material.color.set(l.color);
      mark.children[1].material.color.set(l.id === chosen ? 0xff9500 : 0xffffff);
      mark.userData.size = l.id === chosen ? 13 : 11;
    }
    redraw();
  }

  const grip = new THREE.Object3D();
  scene.add(grip);
  const gizmo = new THREE.TransformControls(camera, canvas);
  gizmo.setSize(touch ? 1.1 : 0.8);
  const handles = gizmo.getHelper();
  scene.add(handles);
  gizmo.addEventListener('change', redraw);
  gizmo.addEventListener('dragging-changed', (e) => {
    controls.enabled = !e.value;
    onHandle(e.value ? 'start' : 'end', grip.position.toArray());
  });
  gizmo.addEventListener('objectChange', () => onHandle('move', grip.position.toArray()));
  canvas.addEventListener('pointercancel', () => gizmo.pointerUp({ button: 0 }));
  /** Whether the handles are a lamp's, which has no Distance, and so keeps its handle along depth. */
  let lampHandle = false;
  /** The handles, at a place; null for none. Left alone while they are dragged. */
  function setHandle(at, { lamp = false } = {}) {
    if (gizmo.dragging) return;
    lampHandle = lamp;
    if (at) {
      grip.position.fromArray(at);
      gizmo.attach(grip);
    } else gizmo.detach();
    redraw();
  }

  /** The lamp near a place on the screen, if one is. */
  function lampNear(x, y) {
    const r = canvas.getBoundingClientRect();
    let best = null;
    for (const [id, mark] of marks) {
      const v = mark.position.clone().project(camera);
      if (v.z > 1) continue;
      const d = Math.hypot(r.left + ((v.x + 1) / 2) * r.width - x, r.top + ((1 - v.y) / 2) * r.height - y);
      if (d < (touch ? 30 : 20) && (!best || d < best.d)) best = { id, d };
    }
    return best?.id ?? null;
  }

  /* ---------- taps and keys ---------- */

  const ray = new THREE.Raycaster();
  /** What is under a point of the canvas, nearest first. */
  function under(x, y) {
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, 1 - ((y - r.top) / r.height) * 2), camera);
    scene.updateMatrixWorld();
    return ray.intersectObjects([...parts.values()].map((p) => p.mesh), false).map((h) => ({ id: h.object.userData.id, uv: h.uv.toArray(), at: h.point.toArray() }));
  }
  let down = null;
  canvas.addEventListener('pointerdown', (e) => {
    // On the middle of the handles it may be meant for what is under them; on the rest, not.
    down = down || (gizmo.dragging && gizmo.axis !== 'XYZ') ? null : { x: e.clientX, y: e.clientY, t: performance.now() };
  });
  canvas.addEventListener('pointerup', (e) => {
    const was = down;
    down = null;
    if (!was || e.button !== 0 || Math.hypot(e.clientX - was.x, e.clientY - was.y) > TAP || performance.now() - was.t > 600) return;
    onTap(under(e.clientX, e.clientY), lampNear(e.clientX, e.clientY));
  });
  canvas.addEventListener('pointercancel', () => { down = null; });

  const keys = new Set();
  const typing = (e) => e.target.closest?.('input, textarea, select, dialog');
  const onKey = (e) => {
    const key = e.key.toLowerCase();
    if (!FLY[key] || typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    keys.add(key);
  };
  const offKey = (e) => {
    if (keys.delete(e.key.toLowerCase()) && !keys.size) told();
  };
  const noKeys = () => keys.clear();
  window.addEventListener('keydown', onKey);
  window.addEventListener('keyup', offKey);
  window.addEventListener('blur', noKeys);

  function fly(seconds) {
    if (!keys.size) return false;
    const way = new THREE.Vector3();
    for (const k of keys) way.add(new THREE.Vector3(...FLY[k]));
    way.applyQuaternion(camera.quaternion).multiplyScalar(seconds * frame.middle * 0.6);
    camera.position.add(way);
    controls.target.add(way);
    return true;
  }

  /* ---------- drawing it ---------- */

  let before = [];
  /** Drawn before each frame: what keeps its size on the screen. */
  const onFrame = (act) => before.push(act);

  /** Everything as far off as it is from the front, for the shadows: drawn again when something has moved. */
  let depths = null;
  const ahead = new THREE.PerspectiveCamera(60, 1, 0.02, 2000);
  const hideMarks = () => {
    const had = [handles, ...marks.values()].map((o) => [o, o.visible]);
    for (const [o] of had) o.visible = false;
    return () => { for (const [o, visible] of had) o.visible = visible; };
  };
  function cast() {
    if (!moved || !shared.shade.value) return;
    moved = false;
    const long = touch ? 512 : 768;
    const [w, h] = frame.aspect >= 1 ? [long, Math.round(long / frame.aspect)] : [Math.round(long * frame.aspect), long];
    if (depths?.width !== w || depths?.height !== h) {
      depths?.dispose();
      depths = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
    }
    Object.assign(ahead, { fov: frame.fov, aspect: frame.aspect });
    ahead.updateProjectionMatrix();
    const tall = 1 / Math.tan((frame.fov * Math.PI) / 360);
    shared.frontBy.value.set(tall / frame.aspect, tall);
    const shown = hideMarks();
    shared.front.value = null;
    shared.casting.value = true;
    renderer.setRenderTarget(depths);
    renderer.render(scene, ahead);
    renderer.setRenderTarget(null);
    shared.casting.value = false;
    shared.front.value = depths.texture;
    shown();
  }

  let swung = 0;
  function draw(seconds) {
    const sways = swaying;
    // Stopped where it is while something is held, so that does not jump.
    if (!held && !keys.size && !gizmo.dragging) swung += seconds;
    const at = camera.position.clone();
    const turned = camera.quaternion.clone();
    if (sways) {
      const far = at.distanceTo(controls.target);
      const t = swung;
      const by = new THREE.Vector3(Math.sin(t * 0.9) * 0.055, Math.sin(t * 0.6 + 1) * 0.022, 0).multiplyScalar(far).applyQuaternion(turned);
      camera.position.add(by);
      camera.lookAt(controls.target);
    }
    camera.updateMatrixWorld();
    const high = Math.tan((camera.fov * Math.PI) / 360) * 2 / (canvas.clientHeight || 1);
    for (const mark of marks.values()) mark.scale.setScalar(mark.position.distanceTo(camera.position) * high * mark.userData.size);
    for (const act of before) act(camera);
    // No handle along depth while it points almost at the eye (D637): there it throws what is moved far; Distance does depth.
    if (!gizmo.dragging) gizmo.showZ = lampHandle || !alongDepth(camera.position.toArray(), grip.position.toArray());
    cast();
    renderer.render(scene, camera);
    if (sways) {
      camera.position.copy(at);
      camera.quaternion.copy(turned);
    }
  }

  /**
   * Pictures of the scene from where the camera is (or, with `front`, as Flat has it), `w × h`, of what the board
   * covers from the front; no handles in them. `act` is given
   * `shoot({ ids, plain, marks })`, which draws some parts (all, with no
   * `ids`) and answers the canvas, to be copied at once; `plain`: each as solid as
   * it is of itself; `marks`: a Map of part to 1–255, drawn instead as that red.
   */
  function keeping(w, h, act, { front = false } = {}) {
    const cam = new THREE.PerspectiveCamera(frame.fov, frame.aspect, camera.near, camera.far);
    if (!front) {
      cam.position.copy(camera.position);
      cam.quaternion.copy(camera.quaternion);
    }
    cam.updateProjectionMatrix();
    const ratio = renderer.getPixelRatio();
    const point = shared.pointSize.value;
    shared.pointSize.value = (point / ratio) * (h / (canvas.clientHeight || h));
    renderer.setPixelRatio(1);
    renderer.setSize(w, h, false);
    cast();
    const back = hideMarks();
    try {
      act(({ ids = null, plain = false, marks: as1 = null } = {}) => {
        const had = [...parts.values()].map((p) => [p, p.material.uniforms.opacity.value]);
        for (const [p] of had) {
          p.pushed.visible = !ids || ids.has(p.id);
          p.material.uniforms.mark.value = (as1?.get(p.id) ?? 0) / 255;
          if (plain) p.material.uniforms.opacity.value = 1;
        }
        renderer.render(scene, cam);
        for (const [p, opacity] of had) {
          p.pushed.visible = true;
          p.material.uniforms.mark.value = 0;
          p.material.uniforms.opacity.value = opacity;
        }
        return canvas;
      });
    } finally {
      back();
      shared.pointSize.value = point;
      renderer.setPixelRatio(ratio);
      fit();
      draw(0);
    }
  }

  let last = 0;
  let slow = 0;
  let going = 0;
  function tick(now) {
    going = requestAnimationFrame(tick);
    const seconds = Math.min(0.1, (now - last) / 1000);
    // Several slow frames in a row, in a page that is seen.
    if (dirty || swaying) {
      slow = now - last > 140 && !document.hidden ? slow + 1 : 0;
      if (slow > 14) {
        slow = 0;
        onSlow();
      }
    }
    last = now;
    const moved = fly(seconds);
    if (controls.update() || moved || dirty || swaying) {
      dirty = false;
      draw(seconds);
    }
  }
  controls.addEventListener('change', redraw);
  fit();
  look();
  going = requestAnimationFrame(tick);

  function close() {
    cancelAnimationFrame(going);
    watcher.disconnect();
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('keyup', offKey);
    window.removeEventListener('blur', noKeys);
    for (const id of [...parts.keys()]) drop(id);
    before = [];
    gizmo.detach();
    gizmo.dispose();
    setLamps([]);
    depths?.dispose();
    ball.dispose();
    controls.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }

  return {
    keeping, put, push, drop, setFrame, look, setLook, setLamps, setHandle, close, onFrame, redraw, under, parts, scene, camera, controls, canvas, THREE,
    ids: () => [...parts.keys()],
    get dragging() { return gizmo.dragging; },
    /** The longest side of a picture it can draw. */
    largest: Math.min(4096, renderer.capabilities.maxTextureSize),
    /** How much is drawn: `{ points, triangles }`. */
    size: () => {
      let points = 0;
      let triangles = 0;
      for (const p of parts.values()) {
        points += p.mesh.geometry.attributes.position?.count ?? 0;
        triangles += (p.mesh.geometry.index?.count ?? 0) / 3;
      }
      return { points, triangles };
    },
  };
}
