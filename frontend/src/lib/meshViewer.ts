/** Zero-dependency WebGL2 OBJ / MTL / Texture / STL / URDF Forward-Kinematics 3D Viewer. */

export interface MeshPart {
  name: string;
  pos: Float32Array;
  nrm: Float32Array;
  uv: Float32Array | null;
  idx: Uint16Array | Uint32Array;
  color: number[];
  spec: number;
  shin: number;
  opacity: number;
  image: HTMLImageElement | null;
  texName: string | null;
  plain?: boolean;
  link?: string;
  Tvis?: number[];
  model?: Float32Array | null;
  nrmM?: Float32Array | null;
}

export interface LoadedMesh {
  parts: MeshPart[];
  faces: number;
  materials: number;
  textures: number;
}

export interface MeshBounds {
  center: number[];
  radius: number;
  dims: number[];
  lo: number[];
  hi: number[];
}

export interface UrdfJoint {
  name: string;
  type: string;
  kind: "rot" | "slide" | "fixed";
  parent: string | null;
  child: string | null;
  T0: number[];
  axis: number[];
  lower: number | null;
  upper: number | null;
  lo: number;
  hi: number;
  mimic: { joint: string; mult: number; off: number } | null;
}

export interface LoadedUrdf {
  file: string;
  parts: MeshPart[];
  links: number;
  movable: UrdfJoint[];
  mimics: UrdfJoint[];
  warn: string[];
  q: Record<string, number>;
  pose: (q?: Record<string, number>) => void;
  check?: { cls: "ok" | "warn" | "bad"; txt: string };
}

export const meshFileUrl = (id: string, ver: string, name: string) =>
  `/api/meshes/objects/${encodeURIComponent(id)}/file?ver=${encodeURIComponent(ver)}&name=${encodeURIComponent(name)}`;

async function fetchText(url: string): Promise<string> {
  const r = await fetch(url);
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j?.error?.message || j?.error || r.statusText);
  }
  return r.text();
}

const loadImage = (src: string): Promise<HTMLImageElement | null> =>
  new Promise((resolve) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => resolve(null);
    im.src = src;
  });

interface MtlEntry {
  Kd: number[];
  Ks: number[];
  Ns: number;
  d: number;
  map_Kd?: string;
  map_d?: string;
  dir?: string;
}

function parseMtl(text: string): Record<string, MtlEntry> {
  const mats: Record<string, MtlEntry> = {};
  let cur: MtlEntry | null = null;
  const lastTok = (rest: string) => (rest.trim().split(/\s+/).pop() || "").replace(/\\/g, "/");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === "#") continue;
    const sp = line.search(/\s/);
    const key = sp < 0 ? line : line.slice(0, sp);
    const rest = sp < 0 ? "" : line.slice(sp + 1);
    if (key === "newmtl") {
      cur = mats[rest.trim()] = { Kd: [0.8, 0.8, 0.8], Ks: [0, 0, 0], Ns: 10, d: 1 };
      continue;
    }
    if (!cur) continue;
    const nums = () => rest.trim().split(/\s+/).map(Number);
    if (key === "Kd" || key === "Ks") cur[key] = nums().slice(0, 3);
    else if (key === "Ns") cur.Ns = nums()[0];
    else if (key === "d") cur.d = nums()[0];
    else if (key === "Tr") cur.d = 1 - nums()[0];
    else if (key === "map_Kd") cur.map_Kd = lastTok(rest);
    else if (key === "map_d") cur.map_d = lastTok(rest);
  }
  return mats;
}

function parseObj(text: string) {
  const P = [0];
  const T = [0];
  const N = [0];
  const px: number[] = [];
  const tx: number[] = [];
  const nx: number[] = [];
  interface Group {
    pos: number[];
    nrm: number[];
    uv: number[];
    idx: number[];
    map: Map<string, number>;
    hasUv: boolean;
  }
  const groups = new Map<string, Group>();
  let mtl = "__default__";
  const libs: string[] = [];
  const group = (name: string) => {
    let g = groups.get(name);
    if (!g) {
      g = { pos: [], nrm: [], uv: [], idx: [], map: new Map(), hasUv: false };
      groups.set(name, g);
    }
    return g;
  };
  let g = group(mtl);
  let faceNo = 0;
  const lines = text.split("\n");
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const c0 = line.charCodeAt(0);
    const c1 = line.charCodeAt(1);
    if (c0 === 118) {
      const a = line.trim().split(/\s+/);
      if (c1 === 32 || c1 === 9) {
        px.push(+a[1], +a[2], +a[3]);
        P.push(px.length / 3 - 1);
      } else if (c1 === 116) {
        tx.push(+a[1], +(a[2] ?? 0));
        T.push(tx.length / 2 - 1);
      } else if (c1 === 110) {
        nx.push(+a[1], +a[2], +a[3]);
        N.push(nx.length / 3 - 1);
      }
    } else if (c0 === 102 && (c1 === 32 || c1 === 9)) {
      const a = line.trim().split(/\s+/).slice(1);
      if (a.length < 3) continue;
      faceNo++;
      const corners = a.map((s) => {
        const q = s.split("/");
        const fix = (v: string | undefined, arr: number[]) => {
          if (v === undefined || v === "") return -1;
          let i = parseInt(v, 10);
          if (i < 0) i = arr.length + i;
          return i;
        };
        return [fix(q[0], P), fix(q[1], T), fix(q[2], N)] as const;
      });
      let flat: number[] | null = null;
      if (corners.some((c) => c[2] < 0)) {
        const v = (k: number) => [px[P[corners[k][0]] * 3], px[P[corners[k][0]] * 3 + 1], px[P[corners[k][0]] * 3 + 2]];
        const p0 = v(0);
        const p1 = v(1);
        const p2 = v(2);
        const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
        const e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
        flat = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
        const l = Math.hypot(...flat) || 1;
        flat = flat.map((x) => x / l);
      }
      const ids = corners.map((c) => {
        const key = c[2] < 0 ? `${c[0]}/${c[1]}/f${faceNo}` : `${c[0]}/${c[1]}/${c[2]}`;
        let id = g.map.get(key);
        if (id === undefined) {
          id = g.pos.length / 3;
          g.map.set(key, id);
          const pi = P[c[0]] * 3;
          g.pos.push(px[pi], px[pi + 1], px[pi + 2]);
          if (c[2] >= 0) {
            const ni = N[c[2]] * 3;
            g.nrm.push(nx[ni], nx[ni + 1], nx[ni + 2]);
          } else if (flat) {
            g.nrm.push(flat[0], flat[1], flat[2]);
          }
          if (c[1] >= 0) {
            const ti = T[c[1]] * 2;
            g.uv.push(tx[ti], tx[ti + 1]);
            g.hasUv = true;
          } else {
            g.uv.push(0, 0);
          }
        }
        return id;
      });
      for (let k = 1; k + 1 < ids.length; k++) g.idx.push(ids[0], ids[k], ids[k + 1]);
    } else if (line.startsWith("usemtl")) {
      mtl = line.slice(6).trim() || "__default__";
      g = group(mtl);
    } else if (line.startsWith("mtllib")) {
      libs.push(line.slice(6).trim().replace(/\\/g, "/"));
    }
  }
  return { groups, libs, faces: faceNo, vertices: P.length - 1 };
}

const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/") + 1);
function joinPath(dir: string, rel: string): string {
  const out: string[] = [];
  for (const s of (dir + String(rel)).replace(/\\/g, "/").split("/")) {
    if (s === "..") out.pop();
    else if (s && s !== ".") out.push(s);
  }
  return out.join("/");
}

export async function fetchMesh(
  id: string,
  ver: string,
  objPath: string,
  onStage?: (msg: string) => void,
  imgCache = new Map<string, Promise<HTMLImageElement | null>>(),
): Promise<LoadedMesh> {
  onStage?.("正在读取原始 OBJ…");
  const text = await fetchText(meshFileUrl(id, ver, objPath));
  onStage?.(`正在解析（${(text.length / 1048576).toFixed(1)} MB）…`);
  await new Promise((r) => setTimeout(r, 0));
  const obj = parseObj(text);
  const mats: Record<string, MtlEntry> = {};
  for (const lib of obj.libs) {
    const lp = joinPath(dirOf(objPath), lib);
    try {
      const ms = parseMtl(await fetchText(meshFileUrl(id, ver, lp)));
      for (const k in ms) ms[k].dir = dirOf(lp);
      Object.assign(mats, ms);
    } catch {
      /* optional mtl */
    }
  }
  const used = new Set<string>();
  const image = async (path: string) => {
    used.add(path);
    let p = imgCache.get(path);
    if (!p) {
      p = loadImage(meshFileUrl(id, ver, path));
      imgCache.set(path, p);
    }
    return p;
  };
  if (obj.libs.length) onStage?.("正在载入贴图…");
  const parts: MeshPart[] = [];
  for (const [name, g] of obj.groups) {
    if (!g.idx.length) continue;
    const m = mats[name] || { Kd: [0.8, 0.8, 0.8], Ks: [0, 0, 0], Ns: 10, d: 1 };
    const tex = m.map_Kd ? joinPath(m.dir || "", m.map_Kd) : null;
    const img = tex && g.hasUv ? await image(tex) : null;
    const n = g.pos.length / 3;
    parts.push({
      name,
      pos: new Float32Array(g.pos),
      nrm: new Float32Array(g.nrm),
      uv: g.hasUv ? new Float32Array(g.uv) : null,
      idx: n > 65535 ? new Uint32Array(g.idx) : new Uint16Array(g.idx),
      color: m.Kd,
      spec: Math.max(...m.Ks),
      shin: m.Ns,
      opacity: m.d ?? 1,
      image: img,
      texName: tex,
    });
  }
  if (!parts.length) throw new Error("OBJ 文件中没有有效三角面");
  return { parts, faces: obj.faces, materials: Object.keys(mats).length, textures: used.size };
}

/* ── URDF kinematics & geometry ── */

const I4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function m4Mul(a: number[], b: number[]): number[] {
  const o = new Array<number>(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
  }
  return o;
}

function m4Pose(xyz: number[], rpy: number[]): number[] {
  const [r, p, y] = rpy;
  const cr = Math.cos(r);
  const sr = Math.sin(r);
  const cp = Math.cos(p);
  const sp = Math.sin(p);
  const cy = Math.cos(y);
  const sy = Math.sin(y);
  return [
    cy * cp, sy * cp, -sp, 0,
    cy * sp * sr - sy * cr, sy * sp * sr + cy * cr, cp * sr, 0,
    cy * sp * cr + sy * sr, sy * sp * cr - cy * sr, cp * cr, 0,
    xyz[0], xyz[1], xyz[2], 1,
  ];
}

function m4Rot(axis: number[], a: number): number[] {
  const l = Math.hypot(...axis) || 1;
  const [x, y, z] = axis.map((v) => v / l);
  const c = Math.cos(a);
  const s = Math.sin(a);
  const t = 1 - c;
  return [
    t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
    t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
    t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
    0, 0, 0, 1,
  ];
}

const m4Move = (v: number[]) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, v[0], v[1], v[2], 1];
const m4Scale = (s: number[]) => [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, 0, 0, 0, 1];

function m3Normal(m: number[]): number[] {
  const a = m[0], b = m[4], c = m[8], d = m[1], e = m[5], f = m[9], g = m[2], h = m[6], i = m[10];
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const D = c * h - b * i, E = a * i - c * g, F = b * g - a * h;
  const G = b * f - c * e, H = c * d - a * f, K = a * e - b * d;
  const det = a * A + b * B + c * C || 1;
  return [A / det, D / det, G / det, B / det, E / det, H / det, C / det, F / det, K / det];
}

function primBox([sx, sy, sz]: number[]) {
  const pos: number[] = [], nrm: number[] = [], idx: number[] = [];
  const h = [sx / 2, sy / 2, sz / 2];
  const faces: [number[], number[], number[]][] = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    [[-1, 0, 0], [0, 1, 0], [0, 0, 1]],
    [[0, 1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
    [[0, 0, -1], [1, 0, 0], [0, 1, 0]],
  ];
  for (const [n, u, v] of faces) {
    const b = pos.length / 3;
    for (const [a, c] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      for (let k = 0; k < 3; k++) pos.push((n[k] + a * u[k] + c * v[k]) * h[k]);
      nrm.push(...n);
    }
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  return { pos, nrm, idx };
}

function primCylinder(r: number, len: number, n = 40) {
  const pos: number[] = [], nrm: number[] = [], idx: number[] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 2 * Math.PI, c = Math.cos(a), s = Math.sin(a);
    pos.push(r * c, r * s, -len / 2, r * c, r * s, len / 2);
    nrm.push(c, s, 0, c, s, 0);
  }
  for (let i = 0; i < n; i++) idx.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
  for (const z of [-len / 2, len / 2]) {
    const c0 = pos.length / 3;
    pos.push(0, 0, z);
    nrm.push(0, 0, Math.sign(z));
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * 2 * Math.PI;
      pos.push(r * Math.cos(a), r * Math.sin(a), z);
      nrm.push(0, 0, Math.sign(z));
    }
    for (let i = 0; i < n; i++) idx.push(c0, c0 + 1 + i, c0 + 2 + i);
  }
  return { pos, nrm, idx };
}

function primSphere(r: number, nu = 32, nv = 20) {
  const pos: number[] = [], nrm: number[] = [], idx: number[] = [];
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const t = (j / nv) * Math.PI, p = (i / nu) * 2 * Math.PI;
      const x = Math.sin(t) * Math.cos(p), y = Math.sin(t) * Math.sin(p), z = Math.cos(t);
      pos.push(r * x, r * y, r * z);
      nrm.push(x, y, z);
    }
  }
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = j * (nu + 1) + i, b = a + nu + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  return { pos, nrm, idx };
}

function parseStl(buf: ArrayBuffer) {
  const dv = new DataView(buf);
  const n = buf.byteLength >= 84 ? dv.getUint32(80, true) : 0;
  const pos: number[] = [];
  if (n && 84 + n * 50 === buf.byteLength) {
    for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) pos.push(dv.getFloat32(84 + i * 50 + 12 + k * 4, true));
  } else {
    const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
    const t = new TextDecoder().decode(buf);
    let m: RegExpExecArray | null;
    while ((m = re.exec(t))) pos.push(+m[1], +m[2], +m[3]);
    pos.length -= pos.length % 9;
  }
  if (!pos.length) throw new Error("STL 文件里没有三角形");
  const nrm: number[] = [];
  for (let i = 0; i < pos.length; i += 9) {
    const e1 = [pos[i + 3] - pos[i], pos[i + 4] - pos[i + 1], pos[i + 5] - pos[i + 2]];
    const e2 = [pos[i + 6] - pos[i], pos[i + 7] - pos[i + 1], pos[i + 8] - pos[i + 2]];
    const c = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const l = Math.hypot(...c) || 1;
    for (let k = 0; k < 3; k++) nrm.push(c[0] / l, c[1] / l, c[2] / l);
  }
  return { pos, nrm, idx: Array.from({ length: pos.length / 3 }, (_, i) => i) };
}

const plainPart = (name: string, g: { pos: number[]; nrm: number[]; idx: number[] }): MeshPart => ({
  name,
  pos: new Float32Array(g.pos),
  nrm: new Float32Array(g.nrm),
  uv: null,
  plain: true,
  idx: g.pos.length / 3 > 65535 ? new Uint32Array(g.idx) : new Uint16Array(g.idx),
  color: [0.72, 0.72, 0.74],
  spec: 0.25,
  shin: 40,
  opacity: 1,
  image: null,
  texName: null,
});

export function checkZeroPose(z: MeshBounds, box: { lo: number[]; hi: number[] } | null, entryName: string): { cls: "ok" | "warn" | "bad"; txt: string } {
  if (!box) return { cls: "warn", txt: "整体模型尚未载入，无法核对零位" };
  const diff = [0, 1, 2].map((k) => Math.max(Math.abs(z.lo[k] - box.lo[k]), Math.abs(z.hi[k] - box.hi[k])) * 1000);
  const mx = Math.max(...diff);
  if (mx <= 1) return { cls: "ok", txt: `零位与 ${entryName} 一致（包围盒最大偏差 ${mx.toFixed(1)} mm）` };
  return {
    cls: mx <= 5 ? "warn" : "bad",
    txt: `零位与 ${entryName} ${mx <= 5 ? "略有出入" : "不一致"}：包围盒相差 ${diff.map((v, k) => "xyz"[k] + " " + v.toFixed(1)).join(" / ")} mm。`,
  };
}

export const jointValText = (j: UrdfJoint, v: number) =>
  j.kind === "slide" ? `${(v * 1000).toFixed(1)} mm` : `${((v * 180) / Math.PI).toFixed(1)}°`;

export const jointRangeText = (j: UrdfJoint) =>
  j.type === "continuous" ? "不限位" : `${jointValText(j, j.lo)} ~ ${jointValText(j, j.hi)}`;

export async function loadUrdf(
  id: string,
  ver: string,
  file: string,
  onStage?: (msg: string) => void,
): Promise<LoadedUrdf> {
  onStage?.("正在读取 URDF…");
  const xml = await fetchText(meshFileUrl(id, ver, file));
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const R = doc.documentElement;
  if (doc.getElementsByTagName("parsererror").length || !R || R.tagName !== "robot") {
    throw new Error("不是合法的 URDF（XML 解析失败，或根元素不是 <robot>）");
  }
  const warn: string[] = [];
  const base = dirOf(file);
  const kids = (el: Element | null, tag: string) => (el ? [...el.children].filter((c) => c.tagName === tag) : []);
  const kid = (el: Element | null, tag: string) => kids(el, tag)[0] || null;
  const nums = (s: string | null | undefined, n: number) => {
    const a = String(s ?? "").trim().split(/\s+/).filter(Boolean).map(Number);
    return a.length === n && a.every(Number.isFinite) ? a : null;
  };
  const num = <T,>(el: Element | null, attr: string, dflt: T): number | T => {
    const v = el && el.getAttribute(attr);
    const x = v == null || v.trim() === "" ? NaN : +v;
    return Number.isFinite(x) ? x : dflt;
  };
  const pose = (el: Element | null) => {
    const o = kid(el, "origin");
    return m4Pose(nums(o?.getAttribute("xyz"), 3) || [0, 0, 0], nums(o?.getAttribute("rpy"), 3) || [0, 0, 0]);
  };
  const named: Record<string, number[]> = {};
  for (const m of kids(R, "material")) {
    const c = nums(kid(m, "color")?.getAttribute("rgba"), 4);
    const mname = m.getAttribute("name");
    if (c && mname) named[mname] = c;
  }
  const links = kids(R, "link").map((l) => ({
    name: l.getAttribute("name") || "",
    vis: kids(l, "visual").map((v) => {
      const m = kid(v, "material");
      const geomEl = kid(v, "geometry");
      return {
        T: pose(v),
        geom:
          kid(geomEl, "mesh") ||
          kid(geomEl, "box") ||
          kid(geomEl, "cylinder") ||
          kid(geomEl, "sphere") ||
          geomEl?.firstElementChild ||
          null,
        rgba: nums(kid(m, "color")?.getAttribute("rgba"), 4) || (m ? named[m.getAttribute("name") || ""] : null) || null,
      };
    }),
  }));
  const linkSet = new Set(links.map((l) => l.name));
  if (!links.length) throw new Error("URDF 里没有 <link>");

  const KIND: Record<string, "rot" | "slide" | "fixed"> = {
    revolute: "rot",
    continuous: "rot",
    prismatic: "slide",
    fixed: "fixed",
  };
  const joints: UrdfJoint[] = kids(R, "joint").map((j) => {
    const type = j.getAttribute("type") || "fixed";
    const lim = kid(j, "limit");
    const mim = kid(j, "mimic");
    const J: UrdfJoint = {
      name: j.getAttribute("name") || "(未命名)",
      type,
      kind: KIND[type] || "fixed",
      parent: kid(j, "parent")?.getAttribute("link") || null,
      child: kid(j, "child")?.getAttribute("link") || null,
      T0: pose(j),
      axis: nums(kid(j, "axis")?.getAttribute("xyz"), 3) || [1, 0, 0],
      lower: num(lim, "lower", null),
      upper: num(lim, "upper", null),
      lo: -Math.PI,
      hi: Math.PI,
      mimic: mim
        ? { joint: mim.getAttribute("joint") || "", mult: Number(num(mim, "multiplier", 1)), off: Number(num(mim, "offset", 0)) }
        : null,
    };
    if (!KIND[type]) warn.push(`关节 ${J.name} 的类型 ${type} 不支持预览，按固定处理`);
    if (!J.parent || !J.child || !linkSet.has(J.parent) || !linkSet.has(J.child)) {
      warn.push(`关节 ${J.name} 连接的部件不存在：${J.parent} → ${J.child}`);
    }
    if (J.kind !== "fixed" && !(Math.hypot(...J.axis) > 1e-9)) {
      warn.push(`关节 ${J.name} 的 axis 是零向量，按 x 轴显示`);
      J.axis = [1, 0, 0];
    }
    return J;
  });

  const childOf = new Set(joints.filter((j) => j.parent && j.child && linkSet.has(j.parent) && linkSet.has(j.child)).map((j) => j.child!));
  const roots = links.map((l) => l.name).filter((n) => !childOf.has(n));
  if (!roots.length) throw new Error("URDF 的关节连成了环，找不到根部件");
  if (roots.length > 1) warn.push(`有 ${roots.length} 个根部件（${roots.join("、")}），未连成单棵树`);

  const order: UrdfJoint[] = [];
  const seen = new Set(roots);
  const queue = [...roots];
  while (queue.length) {
    const p = queue.shift()!;
    for (const j of joints) {
      if (j.parent === p && j.child && linkSet.has(j.child) && !seen.has(j.child)) {
        seen.add(j.child);
        order.push(j);
        queue.push(j.child);
      }
    }
  }
  const lost = links.filter((l) => !seen.has(l.name)).map((l) => l.name);
  if (lost.length) warn.push(`以下部件未连到根部件：${lost.join("、")}`);

  for (const j of order) {
    if (j.mimic && !joints.some((k) => k.name === j.mimic!.joint)) warn.push(`关节 ${j.name} 跟随的关节 ${j.mimic.joint} 不存在`);
    if (j.kind === "fixed" || j.mimic) continue;
    if (j.type === "continuous") {
      j.lo = -Math.PI;
      j.hi = Math.PI;
      continue;
    }
    const span = j.kind === "rot" ? Math.PI : 0.1;
    if (j.lower == null || j.upper == null) warn.push(`关节 ${j.name} 缺少 limit 的 lower / upper`);
    j.lo = j.lower ?? -span;
    j.hi = j.upper ?? span;
    if (j.lo > j.hi) {
      warn.push(`关节 ${j.name} 的 lower 大于 upper`);
      [j.lo, j.hi] = [j.hi, j.lo];
    }
    if (j.lo > 1e-9 || j.hi < -1e-9) warn.push(`关节 ${j.name} 的 0 不在限位内`);
  }

  const meshes = new Map<string, Promise<MeshPart[]>>();
  const imgCache = new Map<string, Promise<HTMLImageElement | null>>();
  const abs = new Set<string>();
  const resolve = (fn: string | null) => {
    let f = String(fn || "").trim().replace(/\\/g, "/");
    if (/^package:\/\//i.test(f)) return joinPath("", f.replace(/^package:\/\/[^/]*\/?/i, ""));
    f = f.replace(/^file:\/\//i, "");
    if (f.startsWith("/")) {
      abs.add(fn || "");
      const k = f.lastIndexOf("/deliver/");
      return joinPath("", k >= 0 ? f.slice(k + 9) : f.split("/").pop() || "");
    }
    return joinPath(base, f);
  };
  const loadPartMesh = (path: string) => {
    let p = meshes.get(path);
    if (!p) {
      p = (async () => {
        const ext = ((path.match(/\.([^./]+)$/) || [])[1] || "").toLowerCase();
        if (ext === "obj") return (await fetchMesh(id, ver, path, undefined, imgCache)).parts;
        if (ext === "stl") {
          const r = await fetch(meshFileUrl(id, ver, path));
          if (!r.ok) throw new Error("读不到 STL 文件");
          return [plainPart(path, parseStl(await r.arrayBuffer()))];
        }
        throw new Error(`格式 .${ext || "?"} 不支持预览`);
      })();
      meshes.set(path, p);
    }
    return p;
  };

  const parts: MeshPart[] = [];
  let nvis = 0;
  for (const l of links) {
    for (const v of l.vis) {
      const g = v.geom;
      const tag = g?.tagName;
      let got: MeshPart[];
      let S = [1, 1, 1];
      onStage?.(`正在载入部件网格（${++nvis}）…`);
      try {
        if (tag === "mesh") {
          got = await loadPartMesh(resolve(g!.getAttribute("filename")));
          S = nums(g!.getAttribute("scale"), 3) || S;
        } else if (tag === "box") {
          const s = nums(g!.getAttribute("size"), 3);
          if (!s) throw new Error("box 缺少 size");
          got = [plainPart("box", primBox(s))];
        } else if (tag === "cylinder") {
          const r = Number(num(g, "radius", 0)), h = Number(num(g, "length", 0));
          if (!(r > 0 && h > 0)) throw new Error("cylinder 缺少 radius / length");
          got = [plainPart("cylinder", primCylinder(r, h))];
        } else if (tag === "sphere") {
          const r = Number(num(g, "radius", 0));
          if (!(r > 0)) throw new Error("sphere 缺少 radius");
          got = [plainPart("sphere", primSphere(r))];
        } else {
          throw new Error(tag ? `几何 <${tag}> 不支持预览` : "visual 里没有 geometry");
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        warn.push(`部件 ${l.name}：${tag === "mesh" ? (g?.getAttribute("filename") || "") + " " : ""}${msg}`);
        continue;
      }
      const Tvis = m4Mul(v.T, m4Scale(S));
      for (const p of got) {
        parts.push({
          ...p,
          link: l.name,
          Tvis,
          model: null,
          nrmM: null,
          ...(p.plain ? { color: (v.rgba || [0.72, 0.72, 0.74, 1]).slice(0, 3), opacity: v.rgba ? v.rgba[3] : 1 } : {}),
        });
      }
    }
  }
  if (abs.size) warn.push(`URDF 使用了绝对路径（建议改为相对路径）：${[...abs].join("、")}`);
  if (!parts.length) throw new Error("URDF 里没有能显示的部件：" + warn.join("；"));

  const movable = order.filter((j) => j.kind !== "fixed" && !j.mimic);
  const mimics = order.filter((j) => j.kind !== "fixed" && !!j.mimic);
  const qInit: Record<string, number> = {};
  for (const j of movable) qInit[j.name] = Math.min(j.hi, Math.max(j.lo, 0));

  const rig: LoadedUrdf = {
    file,
    parts,
    links: links.length,
    movable,
    mimics,
    warn,
    q: qInit,
    pose: (q = rig.q) => {
      const T = new Map<string, number[]>(roots.map((r) => [r, I4]));
      for (const j of order) {
        if (!j.parent || !j.child) continue;
        const Tp = T.get(j.parent);
        if (!Tp) continue;
        const val = j.mimic ? (q[j.mimic.joint] ?? 0) * j.mimic.mult + j.mimic.off : (q[j.name] ?? 0);
        let M = m4Mul(Tp, j.T0);
        if (j.kind === "rot") M = m4Mul(M, m4Rot(j.axis, val));
        else if (j.kind === "slide") {
          const l = Math.hypot(...j.axis) || 1;
          M = m4Mul(M, m4Move(j.axis.map((a) => (a / l) * val)));
        }
        T.set(j.child, M);
      }
      for (const p of parts) {
        const M = m4Mul(T.get(p.link || "") || I4, p.Tvis || I4);
        p.model = new Float32Array(M);
        p.nrmM = new Float32Array(m3Normal(M));
      }
    },
  };
  return rig;
}

/* ── WebGL2 Renderer ── */

function persp(f: number, a: number, n: number, fa: number): number[] {
  const t = 1 / Math.tan(f / 2);
  return [t / a, 0, 0, 0, 0, t, 0, 0, 0, 0, (fa + n) / (n - fa), -1, 0, 0, (2 * fa * n) / (n - fa), 0];
}

function lookAt(e: number[], c: number[], u: number[]): number[] {
  let z = [e[0] - c[0], e[1] - c[1], e[2] - c[2]];
  let l = Math.hypot(...z) || 1;
  z = z.map((v) => v / l);
  let x = [u[1] * z[2] - u[2] * z[1], u[2] * z[0] - u[0] * z[2], u[0] * z[1] - u[1] * z[0]];
  l = Math.hypot(...x) || 1;
  x = x.map((v) => v / l);
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return [
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -(x[0] * e[0] + x[1] * e[1] + x[2] * e[2]),
    -(y[0] * e[0] + y[1] * e[1] + y[2] * e[2]),
    -(z[0] * e[0] + z[1] * e[1] + z[2] * e[2]),
    1,
  ];
}

interface Orbit {
  az: number;
  el: number;
  dist: number;
  target: number[];
}

const eyeOf = (o: Orbit) => {
  const ce = Math.cos(o.el);
  return [
    o.target[0] + o.dist * ce * Math.cos(o.az),
    o.target[1] + o.dist * ce * Math.sin(o.az),
    o.target[2] + o.dist * Math.sin(o.el),
  ];
};

const homeOrbit = (d: MeshBounds): Orbit => ({
  az: -Math.PI * 0.62,
  el: 0.42,
  dist: (d.radius / Math.sin(0.3)) * 1.08,
  target: d.center.slice(),
});

const VS = `#version 300 es
in vec3 aPos; in vec3 aNrm; in vec2 aUv;
uniform mat4 uProj, uView, uModel; uniform mat3 uNrmM;
out vec3 vN; out vec3 vW; out vec2 vUv;
void main(){
  vec4 w = uModel * vec4(aPos, 1.0);
  vN = uNrmM * aNrm;
  vW = w.xyz;
  vUv = aUv;
  gl_Position = uProj * uView * w;
}`;

const FS = `#version 300 es
precision highp float;
in vec3 vN; in vec3 vW; in vec2 vUv;
out vec4 o;
uniform vec3 uColor, uEye;
uniform float uSpec, uShin, uAlpha;
uniform bool uUseTex;
uniform sampler2D uTex;
void main(){
  vec3 n = normalize(vN);
  vec3 v = normalize(uEye - vW);
  if (dot(n, v) < 0.0) n = -n;
  vec4 tex = uUseTex ? texture(uTex, vec2(vUv.x, 1.0 - vUv.y)) : vec4(1.0);
  vec3 base = uColor * tex.rgb;
  vec3 l2 = normalize(vec3(0.4, -0.3, 0.85));
  vec3 l3 = normalize(vec3(-0.6, 0.5, 0.2));
  float d = 0.62*max(dot(n,v),0.0) + 0.38*max(dot(n,l2),0.0) + 0.18*max(dot(n,l3),0.0);
  float s = pow(max(dot(n, normalize(v + l2)), 0.0), clamp(uShin, 2.0, 512.0)) * uSpec * 0.6;
  o = vec4(pow(clamp(base * (0.24 + d) + vec3(s), 0.0, 1.0), vec3(1.0/1.1)), uAlpha * tex.a);
}`;

const I4F = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const I3F = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

export interface MeshViewerInstance {
  useTex: boolean;
  autoRot: boolean;
  dirty: boolean;
  inset: number | (() => number);
  show: (model: { parts: MeshPart[] }, keepView?: boolean) => Promise<MeshBounds | null>;
  clear: () => void;
  reset: () => void;
  destroy: () => void;
}

export function createMeshViewer(canvas: HTMLCanvasElement): MeshViewerInstance {
  const gl = canvas.getContext("webgl2", { antialias: true, premultipliedAlpha: false });
  if (!gl) throw new Error("当前浏览器不支持 WebGL2");

  const compile = (t: number, s: string) => {
    const x = gl.createShader(t)!;
    gl.shaderSource(x, s);
    gl.compileShader(x);
    return x;
  };
  const prog = gl.createProgram()!;
  const vs = compile(gl.VERTEX_SHADER, VS);
  const fs = compile(gl.FRAGMENT_SHADER, FS);
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);

  const U = (n: string) => gl.getUniformLocation(prog, n);
  const u = {
    proj: U("uProj"),
    view: U("uView"),
    color: U("uColor"),
    eye: U("uEye"),
    spec: U("uSpec"),
    shin: U("uShin"),
    alpha: U("uAlpha"),
    useTex: U("uUseTex"),
    tex: U("uTex"),
    model: U("uModel"),
    nrmM: U("uNrmM"),
  };
  const A = {
    pos: gl.getAttribLocation(prog, "aPos"),
    nrm: gl.getAttribLocation(prog, "aNrm"),
    uv: gl.getAttribLocation(prog, "aUv"),
  };

  interface GpuPart {
    vao: WebGLVertexArrayObject;
    bufs: WebGLBuffer[];
    count: number;
    type: number;
    color: number[];
    spec: number;
    shin: number;
    opacity: number;
    tex: WebGLTexture | null;
    src: MeshPart | null;
  }

  let gState: { d: MeshBounds; parts: GpuPart[]; textures: WebGLTexture[] } | null = null;
  let orbit: Orbit | null = null;
  let token = 0;
  let rafId = 0;

  function release() {
    if (!gState) return;
    for (const p of gState.parts) {
      gl!.deleteVertexArray(p.vao);
      p.bufs.forEach((b) => gl!.deleteBuffer(b));
    }
    gState.textures.forEach((t) => gl!.deleteTexture(t));
    gState = null;
  }

  const self: MeshViewerInstance = {
    useTex: true,
    autoRot: false,
    dirty: true,
    inset: 0,
    clear: () => {
      release();
      self.dirty = true;
    },
    reset: () => {
      if (gState) {
        orbit = homeOrbit(gState.d);
        self.dirty = true;
      }
    },
    show: async (model, keepView) => {
      const tok = ++token;
      release();
      const texMap = new Map<HTMLImageElement, WebGLTexture>();
      const textures: WebGLTexture[] = [];
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];

      const parts: GpuPart[] = model.parts.map((p) => {
        const M = p.model;
        for (let i = 0; i < p.pos.length; i += 3) {
          let x = p.pos[i], y = p.pos[i + 1], z = p.pos[i + 2];
          if (M) {
            const X = M[0] * x + M[4] * y + M[8] * z + M[12];
            const Y = M[1] * x + M[5] * y + M[9] * z + M[13];
            z = M[2] * x + M[6] * y + M[10] * z + M[14];
            x = X;
            y = Y;
          }
          if (x < lo[0]) lo[0] = x;
          if (x > hi[0]) hi[0] = x;
          if (y < lo[1]) lo[1] = y;
          if (y > hi[1]) hi[1] = y;
          if (z < lo[2]) lo[2] = z;
          if (z > hi[2]) hi[2] = z;
        }
        let tex: WebGLTexture | null = null;
        if (p.image) {
          tex = texMap.get(p.image) ?? null;
          if (!tex) {
            tex = gl.createTexture()!;
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, p.image);
            gl.generateMipmap(gl.TEXTURE_2D);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
            texMap.set(p.image, tex);
            textures.push(tex);
          }
        }
        const vao = gl.createVertexArray()!;
        gl.bindVertexArray(vao);
        const buf = (data: Float32Array, loc: number, size: number) => {
          const b = gl.createBuffer()!;
          gl.bindBuffer(gl.ARRAY_BUFFER, b);
          gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
          if (loc >= 0) {
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
          }
          return b;
        };
        const bufs = [buf(p.pos, A.pos, 3), buf(p.nrm, A.nrm, 3)];
        if (p.uv && A.uv >= 0) bufs.push(buf(p.uv, A.uv, 2));
        else if (A.uv >= 0) {
          gl.disableVertexAttribArray(A.uv);
          gl.vertexAttrib2f(A.uv, 0, 0);
        }
        const ib = gl.createBuffer()!;
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, p.idx, gl.STATIC_DRAW);
        gl.bindVertexArray(null);
        return {
          vao,
          bufs: bufs.concat([ib]),
          count: p.idx.length,
          type: p.idx instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
          color: p.color,
          spec: p.spec,
          shin: p.shin,
          opacity: p.opacity,
          tex,
          src: p.link !== undefined ? p : null,
        };
      });

      if (tok !== token) {
        parts.forEach((p) => {
          gl.deleteVertexArray(p.vao);
          p.bufs.forEach((b) => gl.deleteBuffer(b));
        });
        textures.forEach((t) => gl.deleteTexture(t));
        return null;
      }

      const d: MeshBounds = {
        center: lo.map((v, k) => (v + hi[k]) / 2),
        radius: Math.max(1e-3, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2),
        dims: hi.map((v, k) => (v - lo[k]) * 1000),
        lo,
        hi,
      };
      parts.sort((a, b) => Number(b.opacity >= 1) - Number(a.opacity >= 1));
      gState = { d, parts, textures };
      if (!keepView || !orbit) orbit = homeOrbit(d);
      self.dirty = true;
      return d;
    },
    destroy: () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      release();
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    },
  };

  function draw() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (!w || !h) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl!.viewport(0, 0, w, h);
    // Warm TaskHub stage background (#ebe7dc)
    gl!.clearColor(0.922, 0.906, 0.863, 1);
    gl!.clear(gl!.COLOR_BUFFER_BIT | gl!.DEPTH_BUFFER_BIT);
    if (!gState || !orbit) return;

    gl!.enable(gl!.DEPTH_TEST);
    gl!.useProgram(prog);
    const r = gState.d.radius;
    const eye = eyeOf(orbit);
    const ins = Math.round((typeof self.inset === "function" ? self.inset() : self.inset) * dpr);
    const vw = Math.max(1, w - ins);
    const asp = vw / h;
    gl!.viewport(0, 0, vw, h);
    gl!.uniformMatrix4fv(
      u.proj,
      false,
      persp(asp < 1 ? 2 * Math.atan(Math.tan(0.3) / asp) : 0.6, asp, Math.max(orbit.dist - 3 * r, r * 0.01), orbit.dist + 3 * r),
    );
    gl!.uniformMatrix4fv(u.view, false, lookAt(eye, orbit.target, [0, 0, 1]));
    gl!.uniform3fv(u.eye, eye);
    gl!.uniform1i(u.tex, 0);

    for (const p of gState.parts) {
      gl!.uniformMatrix4fv(u.model, false, (p.src && p.src.model) || I4F);
      gl!.uniformMatrix3fv(u.nrmM, false, (p.src && p.src.nrmM) || I3F);
      const kd = p.color[0] + p.color[1] + p.color[2] > 0.02 ? p.color : [1, 1, 1];
      const t = self.useTex && p.tex;
      gl!.uniform3fv(u.color, self.useTex ? kd : [0.78, 0.77, 0.74]);
      gl!.uniform1f(u.spec, self.useTex ? p.spec : 0.15);
      gl!.uniform1f(u.shin, p.shin);
      const a = self.useTex ? (p.opacity ?? 1) : 1;
      gl!.uniform1f(u.alpha, a);
      if (a < 0.999) {
        gl!.enable(gl!.BLEND);
        gl!.blendFunc(gl!.SRC_ALPHA, gl!.ONE_MINUS_SRC_ALPHA);
        gl!.depthMask(false);
      } else {
        gl!.disable(gl!.BLEND);
        gl!.depthMask(true);
      }
      gl!.uniform1i(u.useTex, t ? 1 : 0);
      if (t) {
        gl!.activeTexture(gl!.TEXTURE0);
        gl!.bindTexture(gl!.TEXTURE_2D, p.tex);
      }
      gl!.bindVertexArray(p.vao);
      gl!.drawElements(gl!.TRIANGLES, p.count, p.type, 0);
    }
    gl!.depthMask(true);
    gl!.disable(gl!.BLEND);
    gl!.bindVertexArray(null);
  }

  const ptrs = new Map<number, { x: number; y: number }>();
  let pinch0 = 0;
  let mode = "";

  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    mode = e.button === 2 || e.shiftKey ? "pan" : "rot";
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      pinch0 = Math.hypot(a.x - b.x, a.y - b.y);
      mode = "pinch";
    }
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!ptrs.has(e.pointerId) || !orbit) return;
    const p = ptrs.get(e.pointerId)!;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (mode === "pinch" && ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch0 && d > 0) orbit.dist *= pinch0 / d;
      pinch0 = d;
    } else if (mode === "pan") {
      const s = orbit.dist * 0.0016;
      const ca = Math.cos(orbit.az), sa = Math.sin(orbit.az);
      const se = Math.sin(orbit.el), ce = Math.cos(orbit.el);
      const right = [-sa, ca, 0];
      const up = [-se * ca, -se * sa, ce];
      for (let k = 0; k < 3; k++) orbit.target[k] += (-dx * right[k] + dy * up[k]) * s;
    } else {
      orbit.az -= dx * 0.008;
      orbit.el = Math.max(-1.5, Math.min(1.5, orbit.el + dy * 0.008));
    }
    self.dirty = true;
  });
  const upH = (e: PointerEvent) => {
    ptrs.delete(e.pointerId);
    if (ptrs.size < 2) pinch0 = 0;
    if (ptrs.size === 1) mode = "rot";
  };
  canvas.addEventListener("pointerup", upH);
  canvas.addEventListener("pointercancel", upH);
  canvas.addEventListener(
    "wheel",
    (e) => {
      if (!orbit) return;
      e.preventDefault();
      orbit.dist *= Math.exp(e.deltaY * 0.0012);
      self.dirty = true;
    },
    { passive: false },
  );
  canvas.addEventListener("dblclick", () => self.reset());

  const ro = new ResizeObserver(() => {
    self.dirty = true;
  });
  ro.observe(canvas);

  const tick = () => {
    rafId = requestAnimationFrame(tick);
    if (self.autoRot && orbit) {
      orbit.az += 0.006;
      self.dirty = true;
    }
    if (self.dirty) {
      draw();
      self.dirty = false;
    }
  };
  rafId = requestAnimationFrame(tick);

  return self;
}
