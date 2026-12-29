/*! @license
 * 地形等高線著色器改寫自 React Bits「Topography」
 * (https://github.com/DavidHDev/react-bits)。
 * Copyright (c) 2026 David Haz
 *
 * MIT + Commons Clause License Condition v1.0
 *
 * Copyright (c) 2026 David Haz
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, and distribute the Software **as part of an application, website, or product**, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * ## Commons Clause Restriction
 *
 * You may use this Software, including for any commercial purpose, **so long as you do not sell, sublicense, or redistribute the components themselves-whether alone, in a bundle, or as a ported version.**
 *
 * The same restriction covers the React Bits tools (Background Studio, Texture Lab, Shape Magic, Center Stage, Sound Lab and any tools added later) and the sounds in the sound library. **You may not sell, sublicense, or redistribute the tools or the sounds themselves, or offer the tools or a substantially similar copy of them as a hosted service-whether alone, in a bundle, or as a ported version.**
 *
 * What you make with the tools is yours to use. You can use exported code, images, videos, and audio files in any personal or commercial application, website, or product, including paid ones. **You may not sell or redistribute the exports on their own, either individually or as the product itself, such as a sound, texture, background, or template pack.**
 *
 * ## No Warranty
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { useEffect, useRef } from 'react';

/** 開場背景:用 WebGL2 照裝置像素畫會流動的地形等高線,取代放大後偏糊的影片。
 *  高度在頂點算、等高線在像素算,內顯也跑得動。
 *  拿不到 WebGL2、著色器連結失敗或 context 遺失時呼叫 onFail,由呼叫端改回影片。 */

const COLS = 220;
const ROWS = 135;
const X_MIN = -21;
const X_SPAN = 42;
const Z_MIN = -5;
const Z_SPAN = 26;
const TILT = (29 * Math.PI) / 180;
const ORBIT = 9;
const TARGET_Y = 0.4;
const MAX_PIXELS = 1920 * 1080;

const VERTEX = `#version 300 es
precision highp float;
precision highp int;
uniform mat4 uViewProj;
uniform float uTravel;
out float vHeight;
out vec3 vWorld;
out float vDepth;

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
  vec2 i = floor(p);
  vec2 f = p - i;
  ivec2 c = ivec2(i);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = corner(c, f);
  float b = corner(c + ivec2(1, 0), f - vec2(1.0, 0.0));
  float d = corner(c + ivec2(0, 1), f - vec2(0.0, 1.0));
  float e = corner(c + ivec2(1, 1), f - vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(d, e, u.x), u.y);
}
vec2 octave(vec2 p, vec2 shift) {
  return vec2(1.6 * p.x - 1.2 * p.y, 1.2 * p.x + 1.6 * p.y) + shift;
}
float relief(vec2 t) {
  vec2 p = t * 0.45;
  p += 0.8 * vec2(noise(p * 0.42), noise(p * 0.42 + vec2(5.2, 1.3)));
  float n = noise(p) * 0.55;
  p = octave(p, vec2(7.1, 3.7));
  n += noise(p) * 0.15;
  p = octave(p, vec2(1.9, 8.3));
  n += noise(p) * 0.04;
  float s = log(1.0 + exp(7.0 * (3.0 * n + 0.05))) / 7.0;
  return s * s * 1.4 + 0.1 * n;
}

void main() {
  vec2 step = vec2(float(gl_VertexID >> 1) / ${COLS}.0, float(gl_InstanceID + (gl_VertexID & 1)) / ${ROWS}.0);
  vec2 world = vec2(${X_MIN}.0, ${Z_MIN}.0) + step * vec2(${X_SPAN}.0, ${Z_SPAN}.0);
  float h = relief(world + vec2(0.0, uTravel));
  vec4 clip = uViewProj * vec4(world.x, h * 1.7, world.y, 1.0);
  gl_Position = clip;
  vHeight = h;
  vWorld = vec3(world.x, h * 1.7, world.y);
  vDepth = clip.w;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec3 uColor;
uniform float uLineWidth;
uniform float uLight;
in float vHeight;
in vec3 vWorld;
in float vDepth;
out vec4 outColor;

float smoother(float x) {
  x = clamp(x, 0.0, 1.0);
  return x * x * x * (x * (x * 6.0 - 15.0) + 10.0);
}
float stroke(float dist, float width, float density, float crowd) {
  float cover = max(0.0, min(min(width, 1.0), 0.5 * (width + 1.0) - dist));
  return mix(cover, min(width * density, 1.0) * 0.6, crowd);
}

void main() {
  float lc = vHeight * 20.0 + 0.5;
  float density = max(length(vec2(dFdx(vHeight), dFdy(vHeight))) * 20.0, 1e-5);
  float dist = abs(fract(lc + 0.5) - 0.5) / density;
  float major = 1.0 - step(0.5, mod(floor(lc + 0.5), 5.0));
  float depth = max(vDepth, 0.01);
  float width = uLineWidth * clamp(sqrt(${ORBIT}.0 / depth), 0.6, 1.6) * (1.0 + 0.6 * major);
  float cover = stroke(dist, width, density, smoothstep(0.3, 0.75, density * max(width, 1.0)));

  vec3 normal = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
  if (normal.y < 0.0) normal = -normal;
  float sun = clamp(dot(normal, vec3(-0.81, 0.58, -0.02)), 0.0, 1.0);
  float level = mix(0.45, 1.05, smoothstep(0.0, 1.1, vHeight)) * mix(0.45, 1.25, sun * sun) * (1.0 + 0.6 * major);
  float fade = 1.0 - smoother((depth - 14.0) / 13.0);
  float light = cover * level * fade;

  // 線以外鋪一層很淡的地表色,和原本影片的灰底接近
  float ground = mix(0.075, 0.035, uLight) * fade * smoothstep(-0.1, 1.2, vHeight + sun * 0.5);
  float ink = mix(ground, 1.0, (1.0 - exp(-light * 1.8)) * mix(0.92, 0.72, uLight));
  outColor = vec4(uColor * ink, ink);
}`;

/** 固定機位的透視投影(column-major)。 */
function viewProjection(aspect: number): Float32Array {
  const s = Math.sin(TILT);
  const c = Math.cos(TILT);
  const eye = [0, TARGET_Y + s * ORBIT, -c * ORBIT];
  const f = [0, -s, c];
  const r = [1, 0, 0];
  const u = [0, c, s];
  const dot = (a: number[]) => a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2];
  const t = 1 / Math.min(0.6, Math.max(0.32, 0.4877 / aspect));
  const near = 0.05;
  const far = 160;
  const nf = 1 / (near - far);
  const view = [r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r), -dot(u), dot(f), 1];
  const proj = [t / aspect, 0, 0, 0, 0, t, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      for (let k = 0; k < 4; k++) out[col * 4 + row] += proj[k * 4 + row] * view[col * 4 + k];
    }
  }
  return out;
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram | null {
  const program = gl.createProgram();
  if (!program) return null;
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  return gl.getProgramParameter(program, gl.LINK_STATUS) ? program : null;
}

export function TerrainLines({ className, stopped, onFail }: { className: string; stopped: boolean; onFail: () => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const stoppedRef = useRef(stopped);
  stoppedRef.current = stopped;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // canvas 在 effect 裡建立:cleanup 會丟掉 context,同一張 canvas 拿不回可用的
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:100%;height:100%';
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: true, premultipliedAlpha: true });
    const program = gl && createProgram(gl);
    if (!gl || !program) {
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      onFail();
      return;
    }
    host.appendChild(canvas);
    canvas.addEventListener('webglcontextlost', onFail);
    gl.useProgram(program);
    gl.enable(gl.DEPTH_TEST);
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    const uViewProj = uniform('uViewProj');
    const uTravel = uniform('uTravel');
    const uColor = uniform('uColor');
    const uLineWidth = uniform('uLineWidth');
    const uLight = uniform('uLight');

    let cssW = Math.max(1, host.clientWidth);
    let cssH = Math.max(1, host.clientHeight);
    const ro = new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      cssW = Math.max(1, Math.round(rect.width));
      cssH = Math.max(1, Math.round(rect.height));
    });
    ro.observe(host);

    const start = performance.now();
    let frame = 0;
    const draw = (now: number) => {
      if (stoppedRef.current) return;
      frame = requestAnimationFrame(draw);
      // 多給 3.5%,開場推進到 103.5% 時仍是一格對一個實體像素
      const ratio = Math.min((devicePixelRatio || 1) * 1.035, Math.sqrt(MAX_PIXELS / Math.max(1, cssW * cssH)));
      const w = Math.max(1, Math.round(cssW * ratio));
      const h = Math.max(1, Math.round(cssH * ratio));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
        gl.uniformMatrix4fv(uViewProj, false, viewProjection(w / h));
        gl.uniform1f(uLineWidth, 1.15 * ratio);
      }
      const light = document.documentElement.dataset.theme === 'light';
      gl.uniform3f(uColor, light ? 0.067 : 1, light ? 0.067 : 1, light ? 0.067 : 1);
      gl.uniform1f(uLight, light ? 1 : 0);
      gl.uniform1f(uTravel, Math.max(0, now - start) * 0.00045);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (COLS + 1) * 2, ROWS);
    };
    frame = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      canvas.removeEventListener('webglcontextlost', onFail);
      gl.deleteProgram(program);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      canvas.remove();
    };
  }, [onFail]);

  return <div ref={hostRef} className={className} />;
}
