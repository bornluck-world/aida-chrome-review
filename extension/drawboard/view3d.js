import * as THREE from '../vendor/three/three.js';
import { LAMPS_MOST } from './scene.js';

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
  uniform float relight;
  uniform float sun;
  uniform vec3 sunAt;
  uniform int lamps;
  uniform vec3 lampAt[${LAMPS_MOST}];
  uniform vec3 lampColour[${LAMPS_MOST}];
  varying vec2 vUv;
  varying vec2 vPlace;
  varying vec3 vFace;
  varying vec3 vAt;
  varying float vOwn;
  vec3 toLight(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
  vec3 toScreen(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
  // Too bright goes to white slowly, not at once.
  vec3 soft(vec3 c) { return mix(c, 0.8 + 0.2 * (1.0 - exp((0.8 - c) / 0.2)), step(0.8, c)); }
  void main() {
    vec4 p = texture2D(picture, vUv);
    if (p.a * opacity < 0.02) discard;
    // Kept multiplied by its opacity, so an edge does not darken between pixels.
    vec3 c = p.rgb / p.a;
    float alpha = p.a * opacity;
    if (asOther) {
      gl_FragColor = vec4(hasOther ? texture2D(other, vPlace).rgb : vec3(dot(c, vec3(0.1, 0.2, 0.03))), alpha);
      return;
    }
    if (relight + sun > 0.0 || lamps > 0) {
      vec3 face = normalize(vFace);
      if (hasFaces && vOwn < 0.5) {
        vec3 m = texture2D(faces, vPlace).rgb;
        face = normalize(vec3(turn * vec2(1.0 - 2.0 * m.r, 2.0 * m.g - 1.0), 2.0 * m.b - 1.0));
      }
      vec3 light = vec3(1.0 - 0.88 * relight);
      light += vec3(1.0, 0.97, 0.9) * sun * 1.6 * max(dot(face, sunAt), 0.0);
      for (int i = 0; i < ${LAMPS_MOST}; i += 1) {
        if (i >= lamps) break;
        vec3 way = lampAt[i] - vAt;
        float d2 = dot(way, way);
        light += lampColour[i] * (0.08 + 0.92 * max(dot(face, way / sqrt(d2 + 1e-6)), 0.0)) * 3.2 / (1.0 + 5.0 * d2);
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
 * `[{ id, uv }]`. `onView(view)`: the camera was moved by hand, to there.
 * `onSlow()`: it cannot keep up. Throws when the browser has no WebGL2.
 */
export function createView(host, { onTap, onView, onSlow }) {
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
  };
  const blank = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  blank.needsUpdate = true;

  let dirty = true;
  let swaying = false;
  let held = false;
  let as = 'surface';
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
        hasFaces: { value: false }, hasOther: { value: false }, turn: { value: [1, 0, 0, 1] }, opacity: { value: 1 },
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
    part.pushed.position.set(0, 0, 0);
    part.mesh.visible = as === 'surface';
    part.points.visible = as === 'points';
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
    redraw();
  }

  /* ---------- how it is seen ---------- */

  let frame = { aspect: 1, fov: 60, middle: 1.8 };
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
    fit();
  }
  /** The camera, where it was left; or in front of it all. */
  function look(view = null) {
    camera.position.fromArray(view?.from ?? [0, 0, 0]);
    controls.target.fromArray(view?.to ?? [0, 0, -frame.middle]);
    camera.lookAt(controls.target);
    controls.update();
    redraw();
  }
  controls.addEventListener('start', () => { held = true; });
  controls.addEventListener('end', () => {
    held = false;
    told();
  });
  const told = () => onView({ from: camera.position.toArray(), to: controls.target.toArray() });

  /** The scene's settings that are only how it is drawn. */
  function setLook({ show, as: how, point, sway, relight, sun, angle, lamps = [] }) {
    as = how;
    for (const part of parts.values()) {
      part.mesh.visible = as === 'surface';
      part.points.visible = as === 'points';
    }
    shared.asOther.value = show !== 'colour';
    shared.pointSize.value = point * renderer.getPixelRatio();
    shared.relight.value = relight;
    shared.sun.value = sun;
    const r = (angle * Math.PI) / 180;
    shared.sunAt.value.set(Math.sin(r) * 0.95, 0.5, Math.cos(r) * 0.8 + 0.15).normalize();
    shared.lamps.value = Math.min(LAMPS_MOST, lamps.length);
    lamps.slice(0, LAMPS_MOST).forEach((l, i) => {
      shared.lampAt.value[i].fromArray(l.at);
      const c = new THREE.Color(l.color).multiplyScalar(l.power);
      shared.lampColour.value[i].set(c.r, c.g, c.b);
    });
    swaying = sway;
    redraw();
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
    down = down ? null : { x: e.clientX, y: e.clientY, t: performance.now() };
  });
  canvas.addEventListener('pointerup', (e) => {
    const was = down;
    down = null;
    if (!was || e.button !== 0 || Math.hypot(e.clientX - was.x, e.clientY - was.y) > TAP || performance.now() - was.t > 600) return;
    onTap(under(e.clientX, e.clientY));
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

  function draw(now) {
    const sways = swaying && !held && !keys.size;
    const at = camera.position.clone();
    const turned = camera.quaternion.clone();
    if (sways) {
      const far = at.distanceTo(controls.target);
      const t = now / 1000;
      const by = new THREE.Vector3(Math.sin(t * 0.9) * 0.055, Math.sin(t * 0.6 + 1) * 0.022, 0).multiplyScalar(far).applyQuaternion(turned);
      camera.position.add(by);
      camera.lookAt(controls.target);
    }
    for (const act of before) act(camera);
    renderer.render(scene, camera);
    if (sways) {
      camera.position.copy(at);
      camera.quaternion.copy(turned);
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
      draw(now);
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
    controls.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }

  return {
    put, drop, setFrame, look, setLook, close, onFrame, redraw, under, parts, scene, camera, controls, canvas, THREE,
    ids: () => [...parts.keys()],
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
