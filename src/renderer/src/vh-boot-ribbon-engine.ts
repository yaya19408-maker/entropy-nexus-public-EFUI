/**
 * ENTROPY NEXUS 深色開場動畫 — 純 WebGL2 動態流線玻璃緞帶引擎（無外部 Three.js 依賴）
 * 對齊 splash_streamline_spec.md：
 * - 7 條交錯程序化 Catmull-Rom 曲線緞帶（主體寬 3 + 中層螺旋 2 + 細亮邊副絲帶 2）
 * - 平行傳輸最小扭轉框架 + sin(PI*t)^0.55 首尾收尖 + 橫向弧面彎曲
 * - 離線程序化燈箱條紋環境反射 + 雙面 Fresnel 折射高光 + ACES Filmic 色調映射
 * - 3 點補光（主 #E8FFF9 / 副 #2AA889 / 輪廓反光 #CFEA2B）
 * - 支援曲線生長 drawRange（progress 0→1）、整體微旋與完整 dispose() 釋放 WebGL Context
 */

export interface RibbonEngine {
  render: (progress: number, resize?: boolean) => void;
  resize: () => void;
  dispose: () => void;
}

type Vec3 = [number, number, number];

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]) || 1;
const norm = (a: Vec3): Vec3 => mul(a, 1 / len(a));

/** Catmull-Rom 3D 曲線取樣（均勻參數 t ∈ [0,1]） */
function sampleCatmullRom(pts: Vec3[], t: number): Vec3 {
  const n = pts.length - 1;
  const f = Math.max(0, Math.min(n - 1e-6, t * n));
  const i = Math.floor(f);
  const u = f - i;
  const p0 = pts[Math.max(0, i - 1)];
  const p1 = pts[i];
  const p2 = pts[Math.min(n, i + 1)];
  const p3 = pts[Math.min(n, i + 2)];
  const u2 = u * u;
  const u3 = u2 * u;
  const out: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    out[k] = 0.5 * (
      (2 * p1[k]) +
      (-p0[k] + p2[k]) * u +
      (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * u2 +
      (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * u3
    );
  }
  return out;
}

interface RibbonDef {
  pts: Vec3[];
  width: number;
  twistDeg: number;
  arch: number;       // 橫向弧面曲率（玻璃切片折射感）
  color: Vec3;        // RGB 0..1 基底翠綠
  opacity: number;
  delay: number;      // 0..1 錯開啟動
  span: number;       // 生長所佔進度寬度
  specBoost: number;  // 鏡面反光強度
}

// 參考 Gemini_Generated_Image_124c6a6f42c0e390.jpeg 構圖：右側立體玻璃結核心，大弧線斜切向左上與左下甩出
const RIBBONS: RibbonDef[] = [
  // 主體寬緞帶 1：下方寬大翠綠玻璃緞帶，從右下核心斜掠向左下並自然淡入左緣
  {
    pts: [
      [5.8, -0.4, -0.8],
      [3.4, -1.3, 0.5],
      [1.2, -1.1, 1.3],
      [-0.8, -2.1, 0.8],
      [-3.1, -3.5, 0.2],
      [-5.6, -4.6, -0.6],
    ],
    width: 1.32, twistDeg: 115, arch: 0.42,
    color: [0.09, 0.49, 0.42], opacity: 0.84, delay: 0.0, span: 0.72, specBoost: 1.15,
  },
  // 主體寬緞帶 2：中上部主掠緞帶，從右核心甩向左上方
  {
    pts: [
      [5.6, 1.5, -1.2],
      [2.8, 1.9, 0.3],
      [0.8, 0.9, 1.1],
      [-1.4, 1.5, 0.7],
      [-3.8, 2.8, 0.1],
      [-5.8, 3.8, -0.8],
    ],
    width: 1.16, twistDeg: -135, arch: 0.38,
    color: [0.06, 0.36, 0.34], opacity: 0.80, delay: 0.05, span: 0.74, specBoost: 1.05,
  },
  // 主體寬緞帶 3：中右高光螺旋主帶，塑造清透薄荷白主高光
  {
    pts: [
      [4.2, 4.4, -0.4],
      [2.1, 2.6, 1.1],
      [1.5, 0.3, 1.6],
      [2.9, -1.2, 0.9],
      [5.1, -0.2, 0.1],
      [6.4, 2.2, -0.9],
    ],
    width: 0.96, twistDeg: 155, arch: 0.46,
    color: [0.22, 0.72, 0.60], opacity: 0.82, delay: 0.08, span: 0.76, specBoost: 1.35,
  },
  // 中層交錯緞帶 4：環繞中右核心的立體拱圈
  {
    pts: [
      [2.8, -3.2, -1.4],
      [1.6, -0.9, 0.6],
      [2.6, 1.2, 1.5],
      [4.4, 0.7, 0.4],
      [3.9, -1.4, -0.6],
      [1.4, -1.9, -1.2],
    ],
    width: 0.72, twistDeg: -195, arch: 0.50,
    color: [0.14, 0.60, 0.50], opacity: 0.78, delay: 0.12, span: 0.74, specBoost: 1.28,
  },
  // 中層交錯緞帶 5：斜向貫穿左上到右中，豐富前後景深
  {
    pts: [
      [6.1, -2.5, -0.5],
      [3.6, -0.4, 0.9],
      [1.6, 1.2, 0.2],
      [-0.5, 0.6, 1.0],
      [-2.9, 1.4, 0.3],
      [-5.1, 0.4, -0.9],
    ],
    width: 0.58, twistDeg: 175, arch: 0.44,
    color: [0.18, 0.68, 0.57], opacity: 0.76, delay: 0.16, span: 0.72, specBoost: 1.22,
  },
  // 細亮邊副絲帶 6：緊貼主緞帶捕捉強烈銀青鏡面反光
  {
    pts: [
      [5.2, 3.6, 0.3],
      [2.6, 1.8, 1.8],
      [0.6, -0.2, 1.9],
      [2.1, -1.9, 1.3],
      [4.6, -1.1, 0.4],
      [6.0, 1.2, -0.4],
    ],
    width: 0.26, twistDeg: 230, arch: 0.52,
    color: [0.56, 0.92, 0.82], opacity: 0.90, delay: 0.20, span: 0.70, specBoost: 1.55,
  },
  // 細亮邊副絲帶 7：下方甩向左下的高速細亮線
  {
    pts: [
      [5.5, 0.6, 0.2],
      [3.0, -0.8, 1.5],
      [0.8, -1.6, 1.7],
      [-1.5, -2.6, 1.1],
      [-3.8, -3.7, 0.5],
      [-5.8, -4.2, -0.2],
    ],
    width: 0.18, twistDeg: -245, arch: 0.48,
    color: [0.76, 0.95, 0.84], opacity: 0.92, delay: 0.24, span: 0.68, specBoost: 1.65,
  },
];

interface RibbonMesh {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  ibo: WebGLBuffer;
  segs: number;
  cols: number;
  indexCount: number;
  def: RibbonDef;
}

const SEGMENTS = 112;
const CROSS_COLS = 8; // 橫向 8 等分曲面，產生真實圓潤玻璃高光

function buildRibbonData(def: RibbonDef): { verts: Float32Array; indices: Uint16Array } {
  const rows = SEGMENTS + 1;
  const cols = CROSS_COLS + 1;
  const verts = new Float32Array(rows * cols * 8); // pos(3) + norm(3) + uv(2)

  // 最小扭轉平行傳輸框架（Frenet-safe）
  const positions: Vec3[] = [];
  const tangents: Vec3[] = [];
  for (let i = 0; i <= SEGMENTS; i++) {
    const t = i / SEGMENTS;
    positions.push(sampleCatmullRom(def.pts, t));
  }
  for (let i = 0; i <= SEGMENTS; i++) {
    const prev = positions[Math.max(0, i - 1)];
    const next = positions[Math.min(SEGMENTS, i + 1)];
    tangents.push(norm(sub(next, prev)));
  }

  let ref: Vec3 = Math.abs(tangents[0][1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let N = norm(cross(tangents[0], ref));
  let B = norm(cross(tangents[0], N));

  const twistRad = (def.twistDeg * Math.PI) / 180;
  let vi = 0;

  for (let i = 0; i <= SEGMENTS; i++) {
    const t = i / SEGMENTS;
    const T = tangents[i];
    if (i > 0) {
      // 投影上一步法線到新切平面（平行傳輸，無翻轉奇異點）
      const d = dot(N, T);
      const proj = sub(N, mul(T, d));
      if (len(proj) > 1e-4) {
        N = norm(proj);
        B = norm(cross(T, N));
      }
    }
    const ang = t * twistRad;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const rotN: Vec3 = add(mul(N, ca), mul(B, sa));
    const rotB: Vec3 = add(mul(N, -sa), mul(B, ca));

    // spec §4.2: sin(PI * t)^0.55 收尖包絡
    const env = Math.pow(Math.max(0, Math.sin(Math.PI * t)), 0.55);
    const halfW = def.width * 0.5 * (0.04 + 0.96 * env);
    const pCenter = positions[i];

    for (let j = 0; j <= CROSS_COLS; j++) {
      const u = j / CROSS_COLS;
      const s = u * 2 - 1; // -1..1
      // 弓形彎曲截面
      const arcOffset = def.arch * halfW * (1 - s * s);
      const pos = add(add(pCenter, mul(rotN, s * halfW)), mul(rotB, arcOffset));
      // 弧面法線跟隨斜率旋轉
      const slope = -2 * def.arch * s;
      const vNorm = norm(add(mul(rotB, 1), mul(rotN, -slope)));

      verts[vi++] = pos[0];
      verts[vi++] = pos[1];
      verts[vi++] = pos[2];
      verts[vi++] = vNorm[0];
      verts[vi++] = vNorm[1];
      verts[vi++] = vNorm[2];
      verts[vi++] = u;
      verts[vi++] = t;
    }
  }

  const indices = new Uint16Array(SEGMENTS * CROSS_COLS * 6);
  let ii = 0;
  for (let i = 0; i < SEGMENTS; i++) {
    for (let j = 0; j < CROSS_COLS; j++) {
      const a = i * cols + j;
      const b = a + 1;
      const c = (i + 1) * cols + j;
      const d = c + 1;
      indices[ii++] = a; indices[ii++] = c; indices[ii++] = b;
      indices[ii++] = b; indices[ii++] = c; indices[ii++] = d;
    }
  }
  return { verts, indices };
}

function perspective(fovDeg: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan((fovDeg * Math.PI) / 360);
  const nf = 1 / (near - far);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) * nf;
  m[11] = -1;
  m[14] = 2 * far * near * nf;
  return m;
}

function modelMatrix(tx: number, ty: number, tz: number, ry: number, rz: number): Float32Array {
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // M = T * Ry * Rz
  return new Float32Array([
    cy * cz,  sz, -sy * cz, 0,
    -cy * sz, cz,  sy * sz, 0,
    sy,       0,   cy,      0,
    tx,       ty,  tz,      1,
  ]);
}

const VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec2 aUv;

uniform mat4 uProj;
uniform mat4 uView;
uniform mat4 uModel;
uniform vec3 uCamPos;

out vec3 vWorldPos;
out vec3 vNorm;
out vec2 vUv;
out vec3 vView;

void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vWorldPos = wp.xyz;
  vNorm = normalize(mat3(uModel) * aNorm);
  vUv = aUv;
  vView = normalize(uCamPos - wp.xyz);
  gl_Position = uProj * uView * wp;
}`;

const FS = `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vNorm;
in vec2 vUv;
in vec3 vView;

uniform vec3 uColor;
uniform float uOpacity;
uniform float uSpecBoost;
uniform float uRevealEnd;

out vec4 outColor;

// ACES Filmic 色調映射
vec3 aces(vec3 x) {
  x *= 1.15;
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

  // 離線程序化攝影棚燈箱條紋環境反射（對應 spec §4.3 PMREM，強化清透翠綠與薄荷銀青對比）
vec3 sampleStudioEnv(vec3 r) {
  vec3 base = mix(vec3(0.03, 0.14, 0.12), vec3(0.12, 0.42, 0.36), smoothstep(-0.6, 0.85, r.y));
  // 銳利薄荷白主燈箱
  float s1 = smoothstep(0.68, 0.94, r.y * 0.72 + r.x * 0.62);
  // 銀青側面反光帶
  float s2 = smoothstep(0.76, 0.975, abs(dot(r, normalize(vec3(-0.45, 0.78, 0.42)))));
  float s3 = smoothstep(0.80, 0.985, dot(r, normalize(vec3(0.65, -0.35, 0.67))));
  // 細條紋酸黃綠微弱呼應
  float sLime = smoothstep(0.90, 0.992, dot(r, normalize(vec3(-0.55, -0.78, 0.28))));
  // 橫向高光切片感
  float streak = smoothstep(0.24, 0.0, abs(r.z - 0.12)) * smoothstep(-0.2, 0.6, r.x + 0.2);
  vec3 col = base;
  col += vec3(0.86, 0.99, 0.95) * s1 * 1.95;
  col += vec3(0.54, 0.95, 0.83) * s2 * 1.65;
  col += vec3(0.18, 0.82, 0.66) * s3 * 1.35;
  col += vec3(0.81, 0.92, 0.17) * sLime * 0.62;
  col += vec3(0.92, 1.0, 0.98) * streak * 0.85;
  return col;
}

void main() {
  vec3 N = normalize(vNorm);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(vView);
  float ndv = clamp(dot(N, V), 0.0, 1.0);

  // Schlick Fresnel（ior=1.45 -> F0 ≈ 0.034，推強邊緣折射亮感）
  float fresnel = pow(1.0 - ndv, 3.2);
  float rimSharp = pow(1.0 - ndv, 6.0);

  // 三點補光（spec §4.3）
  vec3 Lkey = normalize(vec3(6.0, 8.0, 9.0) - vWorldPos);
  vec3 Lfill = normalize(vec3(10.0, -4.0, 4.0) - vWorldPos);
  vec3 Lrim = normalize(vec3(-2.0, -5.0, 5.0) - vWorldPos);

  float dKey = max(0.0, dot(N, Lkey));
  float dFill = max(0.0, dot(N, Lfill));
  float dRim = max(0.0, dot(N, Lrim));

  // Clearcoat 銳利鏡面高光
  vec3 Hkey = normalize(Lkey + V);
  vec3 Hfill = normalize(Lfill + V);
  float specClear = pow(max(0.0, dot(N, Hkey)), 120.0) * 2.2 * uSpecBoost;
  float specSoft = pow(max(0.0, dot(N, Hkey)), 24.0) * 0.55;
  float specFill = pow(max(0.0, dot(N, Hfill)), 48.0) * 0.72;

  // 環境反射
  vec3 R = reflect(-V, N);
  vec3 env = sampleStudioEnv(R);

  // 緞帶邊緣厚玻璃線條（類似參考圖實拍玻璃片切面）
  float edgeDist = abs(vUv.x * 2.0 - 1.0);
  float glassEdge = smoothstep(0.76, 0.985, edgeDist);
  float midStreak = smoothstep(0.28, 0.0, abs(vUv.x - 0.34)) * 0.38;

  // 合成玻璃光學色（強化清透翠綠與鏡面薄荷高光，對齊參考圖玻璃緞帶飽和度）
  vec3 deepTint = uColor * vec3(0.68, 1.05, 0.98);
  vec3 col = deepTint * (0.42 + 0.92 * dKey)
           + vec3(0.16, 0.74, 0.60) * dFill * 0.72
           + vec3(0.81, 0.92, 0.17) * dRim * 0.28 * (0.35 + 0.65 * glassEdge)
           + env * (0.42 + 1.05 * fresnel) * uSpecBoost
           + vec3(0.92, 1.0, 0.98) * (specClear * 1.15 + specSoft * 0.85 + midStreak * 0.95)
           + vec3(0.56, 0.94, 0.84) * specFill * 0.95
           + vec3(0.86, 0.98, 0.95) * (glassEdge * 0.92 + rimSharp * 0.68);

  // 首尾生長前沿淡淡高亮，收尾平滑透明
  float tipGlow = smoothstep(max(0.0, uRevealEnd - 0.08), uRevealEnd, vUv.y) * step(uRevealEnd, 0.995);
  col += vec3(0.72, 0.98, 0.88) * tipGlow * 0.85;
  float headFade = smoothstep(0.0, 0.05, vUv.y);
  float tailFade = smoothstep(1.0, 0.90, vUv.y);
  float alpha = uOpacity * (0.62 + 0.42 * fresnel + 0.32 * glassEdge + specClear * 0.24) * headFade * tailFade;
  outColor = vec4(aces(col), clamp(alpha, 0.0, 0.96));
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('Failed to create shader');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh) || 'shader compile error';
    gl.deleteShader(sh);
    throw new Error(info);
  }
  return sh;
}

export function createRibbonEngine(canvas: HTMLCanvasElement): RibbonEngine {
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: true,
    premultipliedAlpha: false,
    powerPreference: 'high-performance',
  });
  if (!gl) throw new Error('WebGL2 unavailable');

  const vs = compile(gl, gl.VERTEX_SHADER, VS);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FS);
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) || 'program link error';
    gl.deleteProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error(info);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  const uProj = gl.getUniformLocation(prog, 'uProj');
  const uView = gl.getUniformLocation(prog, 'uView');
  const uModel = gl.getUniformLocation(prog, 'uModel');
  const uCamPos = gl.getUniformLocation(prog, 'uCamPos');
  const viewMat = new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, -12, 1,
  ]);
  const uColor = gl.getUniformLocation(prog, 'uColor');
  const uOpacity = gl.getUniformLocation(prog, 'uOpacity');
  const uSpecBoost = gl.getUniformLocation(prog, 'uSpecBoost');
  const uRevealEnd = gl.getUniformLocation(prog, 'uRevealEnd');

  const meshes: RibbonMesh[] = RIBBONS.map(def => {
    const { verts, indices } = buildRibbonData(def);
    const vao = gl.createVertexArray()!;
    const vbo = gl.createBuffer()!;
    const ibo = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    const stride = 8 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 3 * 4);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 6 * 4);
    gl.bindVertexArray(null);
    return { vao, vbo, ibo, segs: SEGMENTS, cols: CROSS_COLS, indexCount: indices.length, def };
  });

  let width = 1, height = 1;
  let proj = perspective(42, 16 / 9, 0.1, 100);

  const resize = () => {
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (w !== width || h !== height) {
      width = w;
      height = h;
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
      proj = perspective(42, w / h, 0.1, 100);
    }
  };
  resize();

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.enable(gl.DEPTH_TEST);
  gl.depthMask(false); // 半透明多層玻璃緞帶疊合避免硬黑邊
  // 預先確認畫布尺寸（避免初次繪製前 clientWidth 為 0）
  gl.disable(gl.CULL_FACE);

  const easeOutCubic = (t: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);

  const render = (progress: number, doResize = false) => {
    if (doResize) resize();
    const p = Math.max(0, Math.min(1, progress));
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(prog);
    gl.uniformMatrix4fv(uProj, false, proj);
    gl.uniformMatrix4fv(uView, false, viewMat);
    // 整體群組錨定右側，隨進度緩慢繞 Y 軸 20° / Z 軸 6° 旋入最終定格姿勢
    const e = easeOutCubic(p);
    const ry = ((1 - e) * 20 * Math.PI) / 180;
    const rz = ((1 - e) * 6 * Math.PI) / 180;
    gl.uniformMatrix4fv(uModel, false, modelMatrix(2.4, 0.15, 0.0, ry, rz));
    gl.uniform3f(uCamPos, 0, 0, 12);

    for (const m of meshes) {
      const localP = Math.max(0, Math.min(1, (p - m.def.delay) / m.def.span));
      if (localP <= 0.002) continue;
      const g = easeOutCubic(localP);
      const drawSegs = Math.max(1, Math.min(m.segs, Math.ceil(g * m.segs)));
      const drawCount = drawSegs * m.cols * 6;
      gl.uniform3f(uColor, m.def.color[0], m.def.color[1], m.def.color[2]);
      gl.uniform1f(uOpacity, m.def.opacity);
      gl.uniform1f(uSpecBoost, m.def.specBoost);
      gl.uniform1f(uRevealEnd, g);
      gl.bindVertexArray(m.vao);
      gl.drawElements(gl.TRIANGLES, drawCount, gl.UNSIGNED_SHORT, 0);
    }
    gl.bindVertexArray(null);
  };

  const dispose = () => {
    for (const m of meshes) {
      gl.deleteBuffer(m.vbo);
      gl.deleteBuffer(m.ibo);
      gl.deleteVertexArray(m.vao);
    }
    gl.deleteProgram(prog);
    const ext = gl.getExtension('WEBGL_lose_context');
    try { ext?.loseContext(); } catch { /* noop */ }
  };

  return { render, resize, dispose };
}
