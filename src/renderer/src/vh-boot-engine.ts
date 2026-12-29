/*! @license
 * VH 開場地形等高線著色器改寫自 React Bits「Topography」
 * (https://github.com/DavidHDev/react-bits)。
 * Copyright (c) 2026 David Haz
 * MIT + Commons Clause License Condition v1.0（全文見 src/renderer/src/react-bits-NOTICE.md）
 * 僅作為應用程式內部視覺元件使用，不單獨散布。
 */

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mat4Perspective(fovYRad: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovYRad / 2);
  const nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}

function mat4Mul(a: Float32Array, b: Float32Array): Float32Array {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return o;
}

function mat4LookAt(eye: number[], target: number[], up: number[]): Float32Array {
  const z0 = eye[0] - target[0];
  const z1 = eye[1] - target[1];
  const z2 = eye[2] - target[2];
  const zl = Math.hypot(z0, z1, z2) || 1;
  const fx = z0 / zl;
  const fy = z1 / zl;
  const fz = z2 / zl;
  const s0 = up[1] * fz - up[2] * fy;
  const s1 = up[2] * fx - up[0] * fz;
  const s2 = up[0] * fy - up[1] * fx;
  const sl = Math.hypot(s0, s1, s2) || 1;
  const rx = s0 / sl;
  const ry = s1 / sl;
  const rz = s2 / sl;
  const ux = fy * rz - fz * ry;
  const uy = fz * rx - fx * rz;
  const uz = fx * ry - fy * rx;
  return new Float32Array([
    rx, ux, fx, 0,
    ry, uy, fy, 0,
    rz, uz, fz, 0,
    -(rx * eye[0] + ry * eye[1] + rz * eye[2]),
    -(ux * eye[0] + uy * eye[1] + uz * eye[2]),
    -(fx * eye[0] + fy * eye[1] + fz * eye[2]),
    1,
  ]);
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('Shader allocation failed');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || 'Shader compile failed';
    gl.deleteShader(sh);
    throw new Error(log);
  }
  return sh;
}

function linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const p = gl.createProgram();
  if (!p) throw new Error('Program allocation failed');
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(p) || 'Program link failed';
    gl.deleteProgram(p);
    throw new Error(log);
  }
  return p;
}

interface Fbo {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  depth: WebGLRenderbuffer;
  w: number;
  h: number;
}

function createFBO(gl: WebGL2RenderingContext, w: number, h: number): Fbo {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const depth = gl.createRenderbuffer()!;
  gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
  const fbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { fbo, tex, depth, w, h };
}

function deleteFBO(gl: WebGL2RenderingContext, f: Fbo | null): void {
  if (!f) return;
  gl.deleteTexture(f.tex);
  gl.deleteRenderbuffer(f.depth);
  gl.deleteFramebuffer(f.fbo);
}

function cacheUniforms(gl: WebGL2RenderingContext, prog: WebGLProgram): Record<string, WebGLUniformLocation | null> {
  const map: Record<string, WebGLUniformLocation | null> = {};
  const cnt = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < cnt; i++) {
    const info = gl.getActiveUniform(prog, i);
    if (info) map[info.name] = gl.getUniformLocation(prog, info.name);
  }
  return map;
}

function loseGL(gl: WebGL2RenderingContext | null): void {
  try {
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { /* context already lost */ }
}

export const VH_BOOT_HOLD_END = 3050;
export const VH_BOOT_DUR = 3950;
export const VH_BOOT_STEPS = [0, 3, 6, 10, 14, 19, 24, 30, 35, 40, 46, 52, 58, 64, 70, 76, 82, 88, 93, 97, 100];

export interface VhBootEngine {
  render(tMs: number, pSmooth: number, isLight: number, withTopo: boolean): void;
  dispose(): void;
}

/** VH 開場 WebGL2 引擎：React Bits Topography 地形等高線 + 右側立體幾何碎片（黃/萊姆/藍灰/墨） */
export function createVhBootEngine(canvas: HTMLCanvasElement): VhBootEngine {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error('WebGL2 unavailable');

  const topoVS = `#version 300 es
    precision highp float;
    precision highp int;
    uniform ivec2 uOrigin;
    uniform float uCell;
    uniform int uStride;
    uniform float uHeight;
    uniform float uFrequency;
    uniform vec2 uMorph;
    uniform mat4 uViewProj;
    out vec2 vTerrain;
    out float vDepth;
    out vec3 vNormal;

    uint lattice(ivec2 p) {
      uvec2 q = uvec2(p + 1073741824);
      uint h = q.x * 2654435761u + q.y * 2246822519u;
      h = (h ^ (h >> 15u)) * 739982445u;
      h = (h ^ (h >> 12u)) * 695872825u;
      return h ^ (h >> 15u);
    }
    float corner(ivec2 c, vec2 f) {
      uint h = lattice(c);
      vec2 g = vec2(float(h & 65535u), float(h >> 16u)) / 32767.5 - 1.0;
      return dot(g, f);
    }
    float noise(vec2 p) {
      vec2 i = floor(p); vec2 f = p - i; ivec2 c = ivec2(i);
      vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
      return mix(
        mix(corner(c, f), corner(c + ivec2(1,0), f - vec2(1.0,0.0)), u.x),
        mix(corner(c + ivec2(0,1), f - vec2(0.0,1.0)), corner(c + ivec2(1,1), f - vec2(1.0,1.0)), u.x),
        u.y
      );
    }
    vec2 octave(vec2 p, vec2 shift) {
      return vec2(1.6 * p.x - 1.2 * p.y, 1.2 * p.x + 1.6 * p.y) + shift;
    }
    float relief(vec2 t) {
      vec2 p = t * uFrequency;
      vec2 w = vec2(noise(p * 0.42 + uMorph), noise(p * 0.42 - uMorph.yx + vec2(5.2, 1.3)));
      p += w * 0.8;
      float n = noise(p) * 0.55;
      p = octave(p, vec2(7.1, 3.7));
      n += noise(p) * 0.15;
      p = octave(p, vec2(1.9, 8.3));
      n += noise(p) * 0.04;
      float s = log(1.0 + exp(7.0 * (3.0 * n + 0.05))) / 7.0;
      return s * s * 1.4 + 0.1 * n;
    }
    void main() {
      ivec2 stepCoord = ivec2(gl_VertexID >> 1, gl_InstanceID + (gl_VertexID & 1)) * uStride;
      ivec2 local = uOrigin + stepCoord;
      vec2 terrain = vec2(local) * uCell;
      float h = relief(terrain);
      float hx = relief(terrain + vec2(0.05, 0.0));
      float hz = relief(terrain + vec2(0.0, 0.05));
      vNormal = normalize(vec3((h - hx) * uHeight / 0.05, 1.0, (h - hz) * uHeight / 0.05));
      vec4 clip = uViewProj * vec4(terrain.x, h * uHeight, terrain.y, 1.0);
      gl_Position = clip;
      vTerrain = terrain;
      vDepth = clip.w;
    }`;

  const topoFS = `#version 300 es
    precision highp float;
    precision highp int;
    uniform float uFrequency;
    uniform vec2 uMorph;
    uniform float uLines;
    uniform float uLineWidth;
    uniform float uMajor;
    uniform vec3 uColor;
    uniform float uBrightness;
    uniform vec2 uFade;
    uniform float uRefDepth;
    uniform float uReveal;
    uniform float uLightMode;
    uniform float uOpacity;
    in vec2 vTerrain;
    in float vDepth;
    in vec3 vNormal;
    out vec4 outColor;

    uint lattice(ivec2 p) {
      uvec2 q = uvec2(p + 1073741824);
      uint h = q.x * 2654435761u + q.y * 2246822519u;
      h = (h ^ (h >> 15u)) * 739982445u;
      h = (h ^ (h >> 12u)) * 695872825u;
      return h ^ (h >> 15u);
    }
    float corner(ivec2 c, vec2 f) {
      uint h = lattice(c);
      vec2 g = vec2(float(h & 65535u), float(h >> 16u)) / 32767.5 - 1.0;
      return dot(g, f);
    }
    float noise(vec2 p) {
      vec2 i = floor(p); vec2 f = p - i; ivec2 c = ivec2(i);
      vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
      return mix(
        mix(corner(c, f), corner(c + ivec2(1,0), f - vec2(1.0,0.0)), u.x),
        mix(corner(c + ivec2(0,1), f - vec2(0.0,1.0)), corner(c + ivec2(1,1), f - vec2(1.0,1.0)), u.x),
        u.y
      );
    }
    vec2 octave(vec2 p, vec2 shift) {
      return vec2(1.6 * p.x - 1.2 * p.y, 1.2 * p.x + 1.6 * p.y) + shift;
    }
    float relief(vec2 t) {
      vec2 p = t * uFrequency;
      vec2 w = vec2(noise(p * 0.42 + uMorph), noise(p * 0.42 - uMorph.yx + vec2(5.2, 1.3)));
      p += w * 0.8;
      float n = noise(p) * 0.55;
      p = octave(p, vec2(7.1, 3.7));
      n += noise(p) * 0.15;
      p = octave(p, vec2(1.9, 8.3));
      n += noise(p) * 0.04;
      float s = log(1.0 + exp(7.0 * (3.0 * n + 0.05))) / 7.0;
      return s * s * 1.4 + 0.1 * n;
    }
    float smoother(float x) { x = clamp(x, 0.0, 1.0); return x*x*x*(x*(x*6.0-15.0)+10.0); }
    float stroke(float dist, float width, float soft, float density, float crowd) {
      float cover = max(0.0, min(min(width, soft), 0.5 * (width + soft) - dist)) / soft;
      return mix(cover, min(width * density, 1.0) * 0.6, crowd);
    }
    void main() {
      float h = relief(vTerrain);
      float gx = dFdx(h) * uLines;
      float gy = dFdy(h) * uLines;
      float lc = h * uLines + 0.5;
      float density = max(sqrt(gx * gx + gy * gy), 1e-5);
      float dist = abs(fract(lc + 0.5) - 0.5) / density;
      float major = uMajor * (1.0 - step(0.5, mod(floor(lc + 0.5), 5.0)));
      float depth = max(vDepth, 0.01);
      float persp = clamp(sqrt(uRefDepth / depth), 0.65, 1.55);
      float width = uLineWidth * persp * (1.0 + 0.65 * major);
      float crowd = smoothstep(0.30, 0.78, density * width);
      float cover = stroke(dist, width, 1.05, density, crowd);
      float sun = clamp(dot(normalize(vNormal), normalize(vec3(-0.81, 0.58, -0.02))), 0.0, 1.0);
      float level = mix(0.45, 1.08, smoothstep(0.0, 1.1, h)) * mix(0.45, 1.25, sun * sun) * (1.0 + 0.65 * major);
      float fade = 1.0 - smoother((depth - uFade.x) / max(uFade.y - uFade.x, 1e-3));
      float light = cover * level * fade * uBrightness * uReveal;
      if (uLightMode > 0.5) {
        float ink = (1.0 - exp(-light * 1.9)) * 0.90 * uOpacity;
        outColor = vec4(uColor * ink, ink);
        return;
      }
      vec3 col = 1.0 - exp(-uColor * light * 1.9);
      float a = max(max(col.r, col.g), col.b) * uOpacity;
      outColor = vec4(uColor, a);
    }`;

  const shardVS = `#version 300 es
    precision highp float;
    layout(location = 0) in vec3 aPos;
    layout(location = 1) in vec3 aNormal;
    layout(location = 2) in vec3 aBaseColor;
    layout(location = 3) in vec4 aMeta;
    layout(location = 4) in vec3 aOrigin;
    layout(location = 5) in vec2 aExtra;
    uniform mat4 uProj;
    uniform float uProgress;
    uniform float uCamZ;
    uniform vec2 uParallax;
    out vec3 vNormal; out vec3 vColor; out float vAlpha; out vec3 vWorldPos; out float vDepth;
    mat3 rotAxis(vec3 axis, float a) {
      float c = cos(a), s = sin(a), t = 1.0 - c; vec3 k = normalize(axis);
      return mat3(t*k.x*k.x+c,t*k.x*k.y-s*k.z,t*k.x*k.z+s*k.y, t*k.x*k.y+s*k.z,t*k.y*k.y+c,t*k.y*k.z-s*k.x, t*k.x*k.z-s*k.y,t*k.y*k.z+s*k.x,t*k.z*k.z+c);
    }
    void main() {
      float raw = clamp((uProgress - aMeta.y) / aExtra.x, 0.0, 1.0);
      float ease = 1.0 - pow(1.0 - raw, 3.0);
      float globalReach = mix(0.42, 1.0, smoothstep(0.0, 1.0, uProgress));
      float lenScale = ease * globalReach;
      float widScale = mix(0.40, 1.0, ease);
      float ang = mix(aMeta.w, 0.0, ease);
      float angY = mix(aMeta.w * 0.30, 0.0, ease);
      float zOff = mix(aExtra.y * 0.45, 0.0, ease);
      vec3 rel = aPos - aOrigin;
      vec3 grown = vec3(rel.x * lenScale, rel.y * lenScale, rel.z * widScale);
      mat3 m = rotAxis(vec3(0.0,0.0,1.0), ang) * rotAxis(vec3(0.18,0.96,0.12), angY);
      vec3 world = aOrigin + m * grown;
      float lock = smoothstep(0.75, 1.0, raw);
      world.xy += uParallax * (0.35 + (world.z + 2.5) * 0.25) * lock;
      world.z += zOff;
      vNormal = normalize(m * aNormal); vColor = aBaseColor;
      vAlpha = aMeta.x * smoothstep(0.0, 0.22, raw); vWorldPos = world;
      vec3 viewPos = world - vec3(0.0, 0.0, uCamZ); vDepth = -viewPos.z;
      gl_Position = uProj * vec4(viewPos, 1.0);
    }`;

  const shardFS = `#version 300 es
    precision highp float;
    in vec3 vNormal; in vec3 vColor; in float vAlpha; in vec3 vWorldPos; in float vDepth;
    uniform float uIsLight; uniform vec3 uBgColor; out vec4 outColor;
    void main() {
      vec3 N = normalize(gl_FrontFacing ? vNormal : -vNormal);
      vec3 V = normalize(vec3(0.0, 0.0, 5.2) - vWorldPos);
      vec3 L1 = normalize(vec3(0.72, 0.64, 0.58));
      vec3 L2 = normalize(vec3(-0.82, -0.35, 0.44));
      float ndl1 = dot(N, L1), ndl2 = max(dot(N, L2), 0.0);
      float litFloor = mix(0.28, 0.56, uIsLight);
      float lit = mix(litFloor, 1.22, smoothstep(-0.22, 0.42, ndl1));
      vec3 H = normalize(L1 + V);
      float spec = pow(max(dot(N, H), 0.0), 28.0) * 0.48;
      float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
      vec3 col = vColor * lit;
      col += mix(vec3(0.42,0.58,0.90), vec3(0.72,0.84,1.0), uIsLight) * ndl2 * 0.16;
      col += vec3(1.0, 0.99, 0.90) * spec;
      float luma = dot(vColor, vec3(0.299, 0.587, 0.114));
      float darkBoost = (1.0 - uIsLight) * (1.0 - smoothstep(0.05, 0.30, luma));
      col += vec3(0.76, 0.86, 0.95) * rim * (0.20 + 0.58 * darkBoost);
      col += vec3(1.0) * rim * 0.18 * uIsLight;
      float fog = smoothstep(5.4, 9.2, vDepth) * 0.32;
      col = mix(col, uBgColor, fog);
      outColor = vec4(col, vAlpha);
    }`;

  const lineVS = `#version 300 es
    precision highp float;
    layout(location = 0) in vec3 aPos; layout(location = 1) in vec3 aColor;
    layout(location = 2) in vec4 aMeta; layout(location = 3) in vec3 aOrigin;
    uniform mat4 uProj; uniform float uProgress; uniform float uCamZ; uniform vec2 uParallax;
    out vec3 vColor; out float vAlpha;
    void main() {
      float raw = clamp((uProgress - aMeta.y) / 0.18, 0.0, 1.0);
      float ease = 1.0 - pow(1.0 - raw, 3.0);
      float sc = ease * mix(0.28, 1.0, smoothstep(0.0, 1.0, uProgress));
      float a = mix(aMeta.w, 0.0, ease), c = cos(a), s = sin(a);
      vec3 rel = (aPos - aOrigin) * sc;
      vec3 w = aOrigin + vec3(rel.x*c-rel.y*s, rel.x*s+rel.y*c, rel.z);
      w.xy += uParallax * (0.35 + (w.z + 2.5) * 0.20) * smoothstep(0.7, 1.0, raw);
      vColor = aColor; vAlpha = aMeta.x * smoothstep(0.0, 0.24, raw);
      gl_Position = uProj * vec4(w - vec3(0.0, 0.0, uCamZ), 1.0);
    }`;

  const lineFS = `#version 300 es
    precision highp float; in vec3 vColor; in float vAlpha; out vec4 outColor;
    void main() { outColor = vec4(vColor, vAlpha); }`;

  const quadVS = `#version 300 es
    precision highp float; out vec2 vUv;
    void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vUv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

  const blurFS = `#version 300 es
    precision highp float; in vec2 vUv; uniform sampler2D uTex; uniform vec2 uDir; out vec4 outColor;
    void main() {
      vec4 c = texture(uTex, vUv) * 0.227027;
      c += texture(uTex, vUv + uDir * 1.384615) * 0.316216;
      c += texture(uTex, vUv - uDir * 1.384615) * 0.316216;
      c += texture(uTex, vUv + uDir * 3.230769) * 0.070270;
      c += texture(uTex, vUv - uDir * 3.230769) * 0.070270;
      outColor = c;
    }`;

  const compFS = `#version 300 es
    precision highp float;
    in vec2 vUv;
    uniform sampler2D uFar; uniform sampler2D uMid; uniform sampler2D uNear; uniform sampler2D uTopo;
    uniform vec2 uRes; uniform float uTime; uniform float uProgress; uniform float uIsLight; uniform float uTopoOn; uniform vec2 uHubUv;
    out vec4 outColor;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
    void main() {
      vec2 px = vUv * uRes;
      vec3 bgDark = mix(vec3(0.075, 0.092, 0.088), vec3(0.115, 0.145, 0.140), exp(-length((vUv - uHubUv) * vec2(1.4, 1.0)) * 1.55));
      vec3 bgLight = mix(vec3(0.995, 0.998, 0.996), vec3(0.945, 0.962, 0.958), clamp(length((vUv - uHubUv) * vec2(1.1, 1.0)) * 0.95, 0.0, 1.0));
      vec3 col = mix(bgDark, bgLight, uIsLight);

      float gridVis = smoothstep(0.02, 0.42, uTime);
      float gx = abs(fract(px.x / 72.0) - 0.5) * 72.0, gy = abs(fract(px.y / 72.0) - 0.5) * 72.0;
      float line = (1.0 - smoothstep(0.0, 1.05, min(gx, gy)));
      vec3 gridCol = mix(vec3(0.92, 0.95, 0.94), vec3(0.10, 0.12, 0.11), uIsLight);
      col = mix(col, gridCol, line * mix(0.055, 0.050, uIsLight) * gridVis);

      if (uTopoOn > 0.5) {
        vec4 tc = texture(uTopo, vUv);
        col = mix(col, tc.rgb, tc.a);
      }

      vec2 cell = fract(px / 216.0) - 0.5;
      float cx = step(abs(cell.x), 0.032) * step(abs(cell.y), 0.004);
      float cy = step(abs(cell.y), 0.032) * step(abs(cell.x), 0.004);
      col = mix(col, gridCol, max(cx, cy) * mix(0.32, 0.24, uIsLight) * smoothstep(0.22, 0.58, uTime));

      vec4 farC = texture(uFar, vUv), midC = texture(uMid, vUv), nearC = texture(uNear, vUv);
      col = mix(col, farC.rgb, farC.a * 0.92);
      col = mix(col, midC.rgb, midC.a);

      float coreT = clamp((uProgress - 0.80) / 0.19, 0.0, 1.0);
      float coreE = 1.0 - pow(1.0 - coreT, 3.0);
      if (coreT > 0.0) {
        vec2 d = (vUv - uHubUv) * vec2(uRes.x / uRes.y, 1.0);
        float dist = length(d);
        float flash = exp(-dist * 9.5) * (0.36 + 0.35 * (1.0 - coreT));
        float ring = smoothstep(0.0045, 0.0, abs(dist - mix(0.14, 0.042, coreE))) * coreE;
        float coreDot = smoothstep(0.011 * coreE, 0.006 * coreE, dist);
        float retH = smoothstep(0.0018, 0.0, abs(d.y)) * step(abs(d.x), mix(0.0, 0.11, coreE));
        float retV = smoothstep(0.0018, 0.0, abs(d.x)) * step(abs(d.y), mix(0.0, 0.11, coreE));
        vec3 coreHue = mix(vec3(0.84, 0.96, 0.20), vec3(0.56, 0.72, 0.08), uIsLight);
        col += coreHue * flash * mix(0.75, 0.38, uIsLight);
        col = mix(col, coreHue, clamp(ring * 0.85 + coreDot + max(retH, retV) * 0.65, 0.0, 1.0));
      }

      col = mix(col, nearC.rgb, nearC.a * 0.78);
      col += (hash(floor(px)) - 0.5) * mix(0.032, 0.028, uIsLight);
      outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }`;

  const pTopo = linkProgram(gl, topoVS, topoFS);
  const pShard = linkProgram(gl, shardVS, shardFS);
  const pLine = linkProgram(gl, lineVS, lineFS);
  const pBlur = linkProgram(gl, quadVS, blurFS);
  const pComp = linkProgram(gl, quadVS, compFS);

  const uTopo = cacheUniforms(gl, pTopo);
  const uShard = cacheUniforms(gl, pShard);
  const uLine = cacheUniforms(gl, pLine);
  const uBlur = cacheUniforms(gl, pBlur);
  const uComp = cacheUniforms(gl, pComp);

  const PALETTE = {
    yellow: [0.98, 0.84, 0.12], yellowSoft: [0.99, 0.91, 0.36], lime: [0.69, 0.86, 0.14], moss: [0.43, 0.66, 0.15],
    blue: [0.34, 0.50, 0.78], iceBlue: [0.72, 0.81, 0.92], silver: [0.83, 0.87, 0.91], ink: [0.10, 0.12, 0.12], slateDark: [0.20, 0.24, 0.24],
  };
  const pickColor = (rng: () => number, layer: number) => {
    const r = rng();
    if (layer === 0) return r < 0.44 ? PALETTE.yellow : r < 0.62 ? PALETTE.yellowSoft : r < 0.80 ? PALETTE.iceBlue : PALETTE.lime;
    if (layer === 2) return r < 0.36 ? PALETTE.yellow : r < 0.64 ? PALETTE.lime : r < 0.84 ? PALETTE.blue : PALETTE.ink;
    return r < 0.25 ? PALETTE.yellow : r < 0.44 ? PALETTE.lime : r < 0.54 ? PALETTE.moss : r < 0.68 ? PALETTE.blue : r < 0.78 ? PALETTE.iceBlue : r < 0.86 ? PALETTE.silver : r < 0.95 ? PALETTE.ink : PALETTE.slateDark;
  };
  const pushTri = (arr: number[], p0: number[], p1: number[], p2: number[], col: number[], meta: number[], orig: number[], extra: number[]) => {
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
    const bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    for (const p of [p0, p1, p2]) arr.push(p[0], p[1], p[2], nx, ny, nz, col[0], col[1], col[2], meta[0], meta[1], meta[2], meta[3], orig[0], orig[1], orig[2], extra[0], extra[1]);
  };
  const buildShardData = (layer: number, count: number, seed: number) => {
    const rng = makeRng(seed), verts: number[] = [], hubX = 3.38, hubY = 0.24, X_SAFE_MIN = 0.16;
    for (let i = 0; i < count; i++) {
      let ang = 0, isTopSweep = false;
      const zone = rng();
      if (layer === 0) {
        if (zone < 0.26) { ang = Math.PI * (0.90 + rng() * 0.09); isTopSweep = true; }
        else if (zone < 0.66) ang = Math.PI * (1.28 + rng() * 0.28);
        else ang = Math.PI * (0.56 + rng() * 0.32);
      } else if (layer === 2) {
        ang = zone < 0.46 ? Math.PI * (0.72 + rng() * 0.32) : Math.PI * (1.24 + rng() * 0.34);
      } else {
        if (zone < 0.12) { ang = Math.PI * (0.91 + rng() * 0.08); isTopSweep = true; }
        else if (zone < 0.45) ang = Math.PI * (0.56 + rng() * 0.34);
        else if (zone < 0.82) ang = Math.PI * (1.14 + rng() * 0.42);
        else ang = Math.PI * (0.95 + rng() * 0.20);
      }
      const ox = hubX + (rng() - 0.30) * (layer === 1 ? 0.52 : 0.74);
      const oy = hubY + (rng() - 0.5) * (layer === 1 ? 0.84 : 1.10);
      const oz = layer === 0 ? (-1.8 + rng() * 1.0) : layer === 1 ? (-0.68 + rng() * 1.32) : (0.95 + rng() * 0.85);
      const baseR = layer === 0 ? (0.02 + rng() * 0.28) : (0.02 + Math.pow(rng(), 1.9) * 0.60);
      let len = isTopSweep ? (2.1 + rng() * 0.75) : layer === 0 ? (1.1 + rng() * 1.65) : layer === 1 ? (0.55 + Math.pow(rng(), 1.3) * 2.35) : (0.70 + rng() * 1.25);
      const rotStart = (rng() < 0.5 ? -1 : 1) * (0.14 + rng() * 0.26);
      const dx = Math.cos(ang), dy = Math.sin(ang), px = -dy, py = dx;
      const checkMinCos = Math.min(dx, Math.cos(ang + rotStart), Math.cos(ang - rotStart));
      if (checkMinCos < -0.05) {
        const maxLenByX = Math.max(0.24, (ox - X_SAFE_MIN) / (-checkMinCos) - baseR - 0.08);
        len = Math.min(len, maxLenByX);
      }
      const wid = layer === 0 ? (0.085 + rng() * 0.155) : layer === 1 ? (0.020 + Math.pow(rng(), 1.85) * 0.082) : (0.032 + rng() * 0.072);
      const thick = layer === 0 ? (0.028 + rng() * 0.068) : layer === 1 ? (0.030 + rng() * 0.105) : (0.038 + rng() * 0.088);
      const r0 = baseR, rMid = baseR + len * (0.32 + rng() * 0.38), r1 = baseR + len, skew = (rng() - 0.5) * wid * 0.60;
      const A = [ox + dx * r0, oy + dy * r0, oz + (rng() - 0.5) * 0.04];
      const B = [ox + dx * r1, oy + dy * r1, oz + (rng() - 0.5) * 0.20];
      const L = [ox + dx * rMid + px * (wid + skew * 0.22), oy + dy * rMid + py * (wid + skew * 0.22), oz - thick * 0.18];
      const R = [ox + dx * rMid - px * (wid * (0.44 + rng() * 0.56)), oy + dy * rMid - py * (wid * (0.44 + rng() * 0.56)), oz - thick * 0.18];
      const RT = [ox + dx * (rMid * 0.92 + r0 * 0.08) + px * (skew * 0.18), oy + dy * (rMid * 0.92 + r0 * 0.08) + py * (skew * 0.18), oz + thick];
      const RB = [ox + dx * rMid - px * (skew * 0.16), oy + dy * rMid - py * (skew * 0.16), oz - thick * 0.95];
      const col = isTopSweep && rng() < 0.72 ? PALETTE.yellow : pickColor(rng, layer);
      const cS = [col[0] * 0.82, col[1] * 0.84, col[2] * 0.90];
      const sp = layer === 0 ? (Math.pow(rng(), 1.35) * 0.68) : layer === 1 ? (Math.pow(rng(), 1.38) * 0.78) : (0.18 + Math.pow(rng(), 1.2) * 0.62);
      const meta = [layer === 0 ? (0.52 + rng() * 0.32) : layer === 1 ? (0.92 + rng() * 0.08) : (0.40 + rng() * 0.34), sp, 2.0 + rng() * 1.2, rotStart];
      const orig = [hubX, hubY, oz], extra = [0.16 + rng() * 0.04, 0.70 + rng() * 1.5];
      pushTri(verts, A, L, RT, col, meta, orig, extra); pushTri(verts, A, RT, R, cS, meta, orig, extra);
      pushTri(verts, RT, L, B, col, meta, orig, extra); pushTri(verts, RT, B, R, cS, meta, orig, extra);
      pushTri(verts, A, RB, L, cS, meta, orig, extra); pushTri(verts, A, R, RB, col, meta, orig, extra);
      pushTri(verts, RB, B, L, cS, meta, orig, extra); pushTri(verts, RB, R, B, col, meta, orig, extra);
    }
    const vao = gl.createVertexArray()!; gl.bindVertexArray(vao);
    const buf = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    const st = 18 * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, st, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, st, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, st, 24);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, st, 36);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 3, gl.FLOAT, false, st, 52);
    gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 2, gl.FLOAT, false, st, 64);
    gl.bindVertexArray(null);
    return { vao, buf, count: verts.length / 18 };
  };
  const buildWireData = (count: number, seed: number) => {
    const rng = makeRng(seed), verts: number[] = [], hubX = 3.22, hubY = 0.24;
    const seg = (a: number[], b: number[], col: number[], meta: number[], orig: number[]) => {
      for (const p of [a, b]) verts.push(p[0], p[1], p[2], col[0], col[1], col[2], meta[0], meta[1], meta[2], meta[3], orig[0], orig[1], orig[2]);
    };
    for (let i = 0; i < count; i++) {
      const ang = Math.PI * (0.66 + rng() * 0.84), sz = 0.18 + rng() * 0.44;
      const cx = Math.max(0.75 + sz, hubX + Math.cos(ang) * (0.30 + rng() * 1.75));
      const cy = hubY + Math.sin(ang) * (0.25 + rng() * 1.35), cz = -0.45 + rng() * 0.90, a0 = rng() * Math.PI * 2;
      const p0 = [cx + Math.cos(a0) * sz, cy + Math.sin(a0) * sz, cz];
      const p1 = [cx + Math.cos(a0 + 2 + rng() * 0.4) * sz * 0.65, cy + Math.sin(a0 + 2) * sz * 0.65, cz + (rng() - 0.5) * 0.2];
      const p2 = [cx + Math.cos(a0 + 4.1) * sz * 0.35, cy + Math.sin(a0 + 4.1) * sz * 0.35, cz - (rng() - 0.5) * 0.2];
      const col = rng() < 0.55 ? [0.46, 0.58, 0.80] : [0.78, 0.84, 0.26];
      const meta = [0.20 + rng() * 0.22, Math.pow(rng(), 1.3) * 0.68, 1.8 + rng() * 1.0, (rng() < 0.5 ? -1 : 1) * (0.14 + rng() * 0.24)];
      const orig = [hubX, hubY, cz];
      seg(p0, p1, col, meta, orig); seg(p1, p2, col, meta, orig); seg(p2, p0, col, meta, orig);
    }
    const vao = gl.createVertexArray()!; gl.bindVertexArray(vao);
    const buf = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    const st = 13 * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, st, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, st, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, st, 24);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 3, gl.FLOAT, false, st, 40);
    gl.bindVertexArray(null);
    return { vao, buf, count: verts.length / 13 };
  };

  const meshFar = buildShardData(0, 62, 20261229);
  const meshMid = buildShardData(1, 500, 991234);
  const meshNear = buildShardData(2, 22, 774112);
  const meshWire = buildWireData(12, 558811);
  const emptyVao = gl.createVertexArray()!;
  const maxSamples = Math.min(4, (gl.getParameter(gl.MAX_SAMPLES) as number) || 0);
  let fboTopo: Fbo | null = null, fboFar: Fbo | null = null, fboFarTmp: Fbo | null = null;
  let fboMid: Fbo | null = null, fboNear: Fbo | null = null, fboNearTmp: Fbo | null = null;
  let fboMidMS: { fbo: WebGLFramebuffer; color: WebGLRenderbuffer; depth: WebGLRenderbuffer; w: number; h: number } | null = null;
  let curW = 0, curH = 0;

  const createMSFBO = (w: number, h: number, samples: number) => {
    const fbo = gl.createFramebuffer()!; gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    const color = gl.createRenderbuffer()!; gl.bindRenderbuffer(gl.RENDERBUFFER, color);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
    const depth = gl.createRenderbuffer()!; gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT16, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, color, depth, w, h };
  };
  const deleteMSFBO = (f: typeof fboMidMS) => {
    if (!f) return;
    gl.deleteRenderbuffer(f.color);
    gl.deleteRenderbuffer(f.depth);
    gl.deleteFramebuffer(f.fbo);
  };

  const ensureSize = () => {
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(window.innerWidth * dpr));
    const h = Math.max(1, Math.round(window.innerHeight * dpr));
    if (w === curW && h === curH) return;
    curW = w; curH = h; canvas.width = w; canvas.height = h;
    [fboTopo, fboFar, fboFarTmp, fboMid, fboNear, fboNearTmp].forEach(f => deleteFBO(gl, f));
    deleteMSFBO(fboMidMS); fboMidMS = null;
    const fw = Math.max(1, w >> 1), fh = Math.max(1, h >> 1);
    fboTopo = createFBO(gl, w, h);
    fboFar = createFBO(gl, fw, fh); fboFarTmp = createFBO(gl, fw, fh);
    fboMid = createFBO(gl, w, h);
    if (maxSamples >= 2) fboMidMS = createMSFBO(w, h, maxSamples);
    fboNear = createFBO(gl, fw, fh); fboNearTmp = createFBO(gl, fw, fh);
  };

  const runBlur = (src: Fbo, tmp: Fbo, dst: Fbo, strength: number) => {
    gl.useProgram(pBlur); gl.bindVertexArray(emptyVao); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, tmp.fbo); gl.viewport(0, 0, tmp.w, tmp.h);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform1i(uBlur.uTex, 0);
    gl.uniform2f(uBlur.uDir, strength / tmp.w, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo); gl.viewport(0, 0, dst.w, dst.h);
    gl.bindTexture(gl.TEXTURE_2D, tmp.tex);
    gl.uniform2f(uBlur.uDir, 0, strength / dst.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const renderTopo = (tSec: number, pSmooth: number, isLight: number) => {
    if (!fboTopo) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboTopo.fbo);
    gl.viewport(0, 0, fboTopo.w, fboTopo.h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND);

    const aspect = fboTopo.w / fboTopo.h;
    const yaw = 0.24 + tSec * 0.04;
    const eye = [Math.sin(yaw) * -9.0, 7.6, Math.cos(yaw) * -9.0];
    const view = mat4LookAt(eye, [0.4, 0.4, 2.2], [0, 1, 0]);
    const proj = mat4Perspective(clamp(0.4877 / aspect, 0.34, 0.62), aspect, 0.1, 140.0);
    const vp = mat4Mul(proj, view);
    const col = isLight ? [0.102, 0.118, 0.114] : [0.220, 0.949, 0.651];
    gl.useProgram(pTopo); gl.bindVertexArray(emptyVao);
    gl.uniform2i(uTopo.uOrigin, -48, -30);
    gl.uniform1f(uTopo.uCell, 0.36);
    gl.uniform1i(uTopo.uStride, 1);
    gl.uniform1f(uTopo.uHeight, 1.65);
    gl.uniform1f(uTopo.uFrequency, 0.42);
    gl.uniform2f(uTopo.uMorph, tSec * 0.08, -tSec * 0.05);
    gl.uniformMatrix4fv(uTopo.uViewProj, false, vp);
    gl.uniform1f(uTopo.uLines, lerp(6.8, 13.5, pSmooth));
    gl.uniform1f(uTopo.uLineWidth, 1.05);
    gl.uniform1f(uTopo.uMajor, 0.85);
    gl.uniform3f(uTopo.uColor, col[0], col[1], col[2]);
    gl.uniform1f(uTopo.uBrightness, isLight ? 1.15 : 1.10);
    gl.uniform2f(uTopo.uFade, 12.0, 38.0);
    gl.uniform1f(uTopo.uRefDepth, 14.0);
    gl.uniform1f(uTopo.uReveal, lerp(0.58, 1.0, pSmooth));
    gl.uniform1f(uTopo.uLightMode, isLight);
    gl.uniform1f(uTopo.uOpacity, isLight ? lerp(0.18, 0.30, pSmooth) : lerp(0.24, 0.42, pSmooth));
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 96 * 2, 76);
  };

  const renderLayer = (target: { fbo: WebGLFramebuffer; w: number; h: number }, mesh: typeof meshMid, wire: typeof meshWire | null, proj: Float32Array, pSmooth: number, parallax: number[], isLight: number, bgCol: number[]) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, target.w, target.h);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(pShard);
    gl.uniformMatrix4fv(uShard.uProj, false, proj);
    gl.uniform1f(uShard.uProgress, pSmooth);
    gl.uniform1f(uShard.uCamZ, 5.2);
    gl.uniform2f(uShard.uParallax, parallax[0], parallax[1]);
    gl.uniform1f(uShard.uIsLight, isLight);
    gl.uniform3f(uShard.uBgColor, bgCol[0], bgCol[1], bgCol[2]);
    gl.bindVertexArray(mesh.vao); gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    if (wire) {
      gl.useProgram(pLine);
      gl.uniformMatrix4fv(uLine.uProj, false, proj);
      gl.uniform1f(uLine.uProgress, pSmooth);
      gl.uniform1f(uLine.uCamZ, 5.2);
      gl.uniform2f(uLine.uParallax, parallax[0], parallax[1]);
      gl.bindVertexArray(wire.vao); gl.drawArrays(gl.LINES, 0, wire.count);
    }
  };

  return {
    render(tMs: number, pSmooth: number, isLight: number, withTopo: boolean) {
      ensureSize();
      if (!fboTopo || !fboFar || !fboFarTmp || !fboMid || !fboNear || !fboNearTmp) return;
      const tSec = clamp(tMs, 0, VH_BOOT_HOLD_END) / 1000;
      const proj = mat4Perspective((44 * Math.PI) / 180, curW / curH, 0.25, 40.0);
      const parallax = [Math.sin(tSec * 1.45) * 0.045, Math.cos(tSec * 1.05) * 0.032];
      const bgCol = isLight ? [0.96, 0.97, 0.97] : [0.08, 0.095, 0.092];
      const hubU = (proj[0] * 3.38 / 5.2) * 0.5 + 0.5;
      const hubV = (proj[5] * 0.24 / 5.2) * 0.5 + 0.5;

      if (withTopo) renderTopo(tSec, pSmooth, isLight);
      renderLayer(fboFar, meshFar, null, proj, pSmooth, parallax, isLight, bgCol);
      if (fboMidMS) {
        renderLayer(fboMidMS, meshMid, meshWire, proj, pSmooth, parallax, isLight, bgCol);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fboMidMS.fbo);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fboMid.fbo);
        gl.blitFramebuffer(0, 0, curW, curH, 0, 0, curW, curH, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      } else {
        renderLayer(fboMid, meshMid, meshWire, proj, pSmooth, parallax, isLight, bgCol);
      }
      renderLayer(fboNear, meshNear, null, proj, pSmooth, parallax, isLight, bgCol);
      runBlur(fboFar, fboFarTmp, fboFar, 1.85);
      runBlur(fboNear, fboNearTmp, fboNear, 3.15);

      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, curW, curH);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
      gl.useProgram(pComp); gl.bindVertexArray(emptyVao);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, fboFar.tex); gl.uniform1i(uComp.uFar, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, fboMid.tex); gl.uniform1i(uComp.uMid, 1);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, fboNear.tex); gl.uniform1i(uComp.uNear, 2);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, fboTopo.tex); gl.uniform1i(uComp.uTopo, 3);
      gl.uniform2f(uComp.uRes, curW, curH);
      gl.uniform1f(uComp.uTime, tSec);
      gl.uniform1f(uComp.uProgress, pSmooth);
      gl.uniform1f(uComp.uIsLight, isLight);
      gl.uniform1f(uComp.uTopoOn, withTopo ? 1.0 : 0.0);
      gl.uniform2f(uComp.uHubUv, hubU, hubV);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      [fboTopo, fboFar, fboFarTmp, fboMid, fboNear, fboNearTmp].forEach(f => deleteFBO(gl, f));
      deleteMSFBO(fboMidMS); fboMidMS = null;
      [meshFar, meshMid, meshNear, meshWire].forEach(m => { gl.deleteBuffer(m.buf); gl.deleteVertexArray(m.vao); });
      gl.deleteVertexArray(emptyVao);
      [pTopo, pShard, pLine, pBlur, pComp].forEach(p => gl.deleteProgram(p));
      loseGL(gl);
    },
  };
}

export interface VhUpdateEngine {
  render(loopMs: number, pulse: number): void;
  dispose(): void;
}

/** VH 更新畫面 WebGL2 引擎：綠色立體透視方柱（#38F2A6 / #1A1E1D / #EBF0EE）+ Glow Mode 1（柔光） */
export function createVhUpdateEngine(canvas: HTMLCanvasElement): VhUpdateEngine {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error('WebGL2 unavailable');

  const boxVS = `#version 300 es
    precision highp float;
    layout(location = 0) in vec3 aPos;
    layout(location = 1) in vec3 aNormal;
    layout(location = 2) in vec2 aFaceUV;
    layout(location = 3) in vec2 aBoxSize;
    layout(location = 4) in float aBoxZ0;
    uniform mat4 uProj;
    uniform vec2 uVpShift;
    uniform float uZTravel;
    uniform float uLoopLen;
    out vec3 vNormal; out vec2 vFaceUV; out vec2 vBoxSize; out float vViewZ; out vec3 vWorldPos;
    void main() {
      float wrappedZ0 = mod(aBoxZ0 + uZTravel, uLoopLen) - uLoopLen + 1.5;
      vec3 p = aPos;
      p.z = wrappedZ0 + (aPos.z - aBoxZ0);
      vec4 cp = uProj * vec4(p, 1.0);
      cp.xy += uVpShift * cp.w;
      gl_Position = cp;
      vNormal = aNormal; vFaceUV = aFaceUV; vBoxSize = aBoxSize; vViewZ = -p.z; vWorldPos = p;
    }`;

  const boxFS = `#version 300 es
    precision highp float;
    in vec3 vNormal; in vec2 vFaceUV; in vec2 vBoxSize; in float vViewZ; in vec3 vWorldPos;
    uniform float uPulse;
    out vec4 outColor;
    void main() {
      vec3 N = normalize(vNormal);
      vec2 toShaft = normalize(-vWorldPos.xy + vec2(0.0001));
      float facing = dot(N.xy, toShaft);
      float capFace = abs(N.z);
      vec3 cInk  = vec3(0.102, 0.118, 0.114);
      vec3 cMint = vec3(0.220, 0.949, 0.651);
      vec3 cLite = vec3(0.922, 0.941, 0.933);
      vec3 darkCol = cInk;
      vec3 midCol  = mix(cInk, cMint, 0.42);
      vec3 litCol  = mix(cMint, cLite, 0.14);
      vec3 base = darkCol;
      if (capFace > 0.5) base = mix(cInk, mix(cInk, cMint, 0.28), smoothstep(2.2, 10.5, length(vWorldPos.xy)));
      else if (facing > 0.52) base = mix(midCol, litCol, smoothstep(0.52, 0.92, facing));
      else if (facing > -0.15) base = mix(darkCol, midCol, smoothstep(-0.15, 0.52, facing));
      vec2 gUV = vFaceUV * 1.45;
      vec2 fw = fwidth(gUV);
      vec2 cell = abs(fract(gUV - 0.5) - 0.5) / max(fw, vec2(0.0001));
      float gridLine = 1.0 - clamp(min(cell.x, cell.y), 0.0, 1.0);
      vec2 sUV = vFaceUV * 4.35;
      vec2 sfw = fwidth(sUV);
      vec2 scell = abs(fract(sUV - 0.5) - 0.5) / max(sfw, vec2(0.0001));
      float subGrid = 1.0 - clamp(min(scell.x, scell.y), 0.0, 1.0);
      vec2 tileId = floor(vFaceUV * 0.95);
      float tileNoise = fract(sin(dot(tileId, vec2(91.7, 267.3))) * 43758.5);
      base *= mix(0.78, 1.14, tileNoise);
      vec3 gCol = facing > 0.52 ? cInk : mix(cMint, cLite, 0.45);
      base = mix(base, gCol, gridLine * (facing > 0.52 ? 0.34 : 0.24));
      base = mix(base, gCol, subGrid * 0.08);
      vec2 edgeDist = min(vFaceUV, vBoxSize - vFaceUV);
      vec2 efw = fwidth(vFaceUV);
      float edge = 1.0 - clamp(min(edgeDist.x / max(efw.x, 0.0001), edgeDist.y / max(efw.y, 0.0001)) * 0.65, 0.0, 1.0);
      base = mix(base, cLite, edge * (0.55 + 0.20 * uPulse));
      float haze = smoothstep(13.0, 36.0, vViewZ);
      base = mix(base, cLite, haze * 0.94);
      float emerge = smoothstep(46.0, 24.0, vViewZ);
      outColor = vec4(base, emerge);
    }`;

  const quadVS = `#version 300 es
    precision highp float; out vec2 vUv;
    void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vUv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

  const compFS = `#version 300 es
    precision highp float;
    in vec2 vUv;
    uniform sampler2D uScene; uniform vec2 uRes; uniform vec2 uSunUv; uniform float uTime; uniform float uPulse;
    out vec4 outColor;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float arcRing(vec2 p, float r, float w, float a0, float a1) {
      float dist = length(p);
      float band = 1.0 - smoothstep(w * 0.5 - 0.0018, w * 0.5 + 0.0018, abs(dist - r));
      float a = atan(p.y, p.x);
      float rel = mod(a - a0 + 6.2831853, 6.2831853);
      float span = mod(a1 - a0 + 6.2831853, 6.2831853);
      return band * smoothstep(0.0, 0.025, rel) * (1.0 - smoothstep(span - 0.025, span, rel));
    }
    void main() {
      float aspect = uRes.x / uRes.y;
      vec2 d = (vUv - uSunUv) * vec2(aspect, 1.0);
      float sunDist = length(d);
      vec3 cInk  = vec3(0.102, 0.118, 0.114);
      vec3 cMint = vec3(0.220, 0.949, 0.651);
      vec3 cLite = vec3(0.922, 0.941, 0.933);
      // 定案 Glow Mode 1（柔光版）：主控底色平順過渡，交由外層靜態 radial-gradient 疊出柔光
      vec3 sky = mix(mix(cInk, cMint, 0.22), cInk, smoothstep(0.0, 0.85, sunDist));
      vec2 px = vUv * uRes;
      vec2 gcell = abs(fract(px / 34.0) - 0.5);
      sky += cLite * (1.0 - smoothstep(0.03, 0.06, max(gcell.x, gcell.y))) * 0.08;
      float rot = uTime * 0.18;
      float a1 = arcRing(d, 0.20, 0.014, -0.6 + rot, 2.3 + rot);
      float a2 = arcRing(d, 0.30, 0.040, 1.1 - rot * 0.7, 4.4 - rot * 0.7);
      float a3 = arcRing(d, 0.42, 0.010, -2.1 + rot * 0.5, 1.6 + rot * 0.5);
      float a4 = arcRing(d, 0.55, 0.024, 0.4 - rot * 0.35, 3.8 - rot * 0.35);
      sky = mix(sky, cInk, clamp(a2 * 0.46 + a4 * 0.36, 0.0, 1.0));
      sky = mix(sky, cLite, clamp(a1 * 0.58 + a3 * 0.48, 0.0, 1.0));
      vec4 sceneC = texture(uScene, vUv);
      vec3 col = mix(sky, sceneC.rgb, sceneC.a);
      float rays = 0.0;
      vec2 stepVec = (uSunUv - vUv) / 24.0;
      vec2 sUv = vUv; float decay = 1.0;
      for (int i = 0; i < 24; i++) {
        sUv += stepVec * 0.88;
        rays += (1.0 - texture(uScene, clamp(sUv, 0.0, 1.0)).a) * decay * 0.060;
        decay *= 0.93;
      }
      col = min(col + cLite * rays * exp(-sunDist * 1.45) * 0.14, cLite);
      col += (hash(floor(px)) - 0.5) * 0.020;
      outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }`;

  const pBox = linkProgram(gl, boxVS, boxFS);
  const pComp = linkProgram(gl, quadVS, compFS);
  const uBox = cacheUniforms(gl, pBox);
  const uComp = cacheUniforms(gl, pComp);

  const verts: number[] = [];
  const addQuad = (p0: number[], p1: number[], p2: number[], p3: number[], n: number[], w: number, h: number, az: number) => {
    for (const [p, uv] of [[p0, [0, 0]], [p1, [w, 0]], [p2, [w, h]], [p0, [0, 0]], [p2, [w, h]], [p3, [0, h]]] as const) {
      verts.push(p[0], p[1], p[2], n[0], n[1], n[2], uv[0], uv[1], w, h, az);
    }
  };
  const addBox = (cx: number, cy: number, z0: number, z1: number, bw: number, bh: number, az: number) => {
    const x0 = cx - bw / 2, x1 = cx + bw / 2, y0 = cy - bh / 2, y1 = cy + bh / 2, d = z1 - z0;
    addQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], bw, bh, az);
    addQuad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], bw, bh, az);
    addQuad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], d, bh, az);
    addQuad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], d, bh, az);
    addQuad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], bw, d, az);
    addQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], bw, d, az);
  };

  const rng = makeRng(202629), loopLen = 58.0;
  for (let i = 0; i < 84; i++) {
    const ringA = rng() * Math.PI * 2;
    const rightWeight = Math.cos(ringA) > 0.0 ? 1.02 : 0.92;
    const dist = (2.10 + Math.pow(rng(), 0.72) * 5.8) * rightWeight;
    const cx = Math.cos(ringA) * dist, cy = Math.sin(ringA) * dist;
    const bw = 0.28 + rng() * 0.68, bh = 0.28 + rng() * 0.66;
    const z0 = -((i / 84) * loopLen + rng() * 1.2), zLen = 5.5 + rng() * 5.8;
    addBox(cx, cy, z0, z0 + zLen, bw, bh, z0);
    if (rng() < 0.72) {
      const wingW = bw * (0.85 + rng() * 1.15), wingH = bh * (0.28 + rng() * 0.34);
      const wz = z0 + rng() * (zLen * 0.55), wLen = 0.6 + rng() * 2.4;
      const offX = (rng() < 0.5 ? -1 : 1) * (bw * 0.45 + wingW * 0.28);
      addBox(cx + offX, cy + (rng() - 0.5) * bh * 0.4, wz, wz + wLen, wingW, wingH, z0);
    }
    if (rng() < 0.55) {
      const finZ = z0 + rng() * zLen * 0.4, finLen = 2.0 + rng() * 3.2;
      addBox(cx + (rng() < 0.5 ? -1 : 1) * (bw * 0.56), cy, finZ, Math.min(z0 + zLen, finZ + finLen), 0.14, bh * (0.8 + rng() * 0.5), z0);
    }
  }

  const vao = gl.createVertexArray()!; gl.bindVertexArray(vao);
  const buf = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
  const st = 11 * 4;
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, st, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, st, 12);
  gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, st, 24);
  gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 2, gl.FLOAT, false, st, 32);
  gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 1, gl.FLOAT, false, st, 40);
  gl.bindVertexArray(null);
  const vertCount = verts.length / 11;
  const emptyVao = gl.createVertexArray()!;
  let fboScene: Fbo | null = null, curW = 0, curH = 0;

  const ensureSize = () => {
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(window.innerWidth * dpr));
    const h = Math.max(1, Math.round(window.innerHeight * dpr));
    if (w === curW && h === curH) return;
    curW = w; curH = h; canvas.width = w; canvas.height = h;
    deleteFBO(gl, fboScene);
    fboScene = createFBO(gl, w, h);
  };

  return {
    render(loopMs: number, pulse: number) {
      ensureSize();
      if (!fboScene) return;
      const tSec = loopMs / 1000;
      const proj = mat4Perspective((62 * Math.PI) / 180, curW / curH, 0.2, 70.0);
      const vpShift = [-0.46, 0.48];
      const sunUv = [(vpShift[0] + 1) * 0.5, (vpShift[1] + 1) * 0.5];
      const zTravel = tSec * 4.6;

      gl.bindFramebuffer(gl.FRAMEBUFFER, fboScene.fbo);
      gl.viewport(0, 0, curW, curH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND);
      gl.useProgram(pBox);
      gl.uniformMatrix4fv(uBox.uProj, false, proj);
      gl.uniform2f(uBox.uVpShift, vpShift[0], vpShift[1]);
      gl.uniform1f(uBox.uZTravel, zTravel);
      gl.uniform1f(uBox.uLoopLen, loopLen);
      gl.uniform1f(uBox.uPulse, pulse);
      gl.bindVertexArray(vao);
      gl.drawArrays(gl.TRIANGLES, 0, vertCount);

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, curW, curH);
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(pComp);
      gl.bindVertexArray(emptyVao);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, fboScene.tex);
      gl.uniform1i(uComp.uScene, 0);
      gl.uniform2f(uComp.uRes, curW, curH);
      gl.uniform2f(uComp.uSunUv, sunUv[0], sunUv[1]);
      gl.uniform1f(uComp.uTime, tSec);
      gl.uniform1f(uComp.uPulse, pulse);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      deleteFBO(gl, fboScene);
      gl.deleteBuffer(buf); gl.deleteVertexArray(vao); gl.deleteVertexArray(emptyVao);
      gl.deleteProgram(pBox); gl.deleteProgram(pComp);
      loseGL(gl);
    },
  };
}
