import { DEPTH_REACH, NEBULA_LIMIT } from './scene.ts';

/**
 * Lines, dots and nodes share one camera. Zoom is in device pixels per world unit. `uTilt` slides near things
 * one way and far things the other, which is the whole of the drift: no geometry is touched while it moves.
 */
const COMMON = `#version 300 es
precision highp float;
precision highp int;
uniform vec2 uView;
uniform vec3 uCamera;
uniform vec2 uTilt;
uniform float uPixel;
uniform float uFade;
uniform highp sampler2D uLight;
vec2 place(vec2 world, float depth) {
  vec2 p = (world + uTilt * depth * ${DEPTH_REACH.toFixed(1)} - uCamera.xy) * uCamera.z;
  return p;
}
vec4 toClip(vec2 pixels) { return vec4(pixels.x / uView.x * 2., -pixels.y / uView.y * 2., 0., 1.); }
/* 1 is normal, less is dimmed, more is lit up. */
float lightOf(uint owner) { return texelFetch(uLight, ivec2(int(owner) & 255, int(owner) >> 8), 0).r * 2.55; }
`;

export const LINE_VERTEX = `${COMMON}
layout(location = 0) in vec4 aEnds;
layout(location = 1) in vec4 aJoints;
layout(location = 2) in vec4 aStyle;
layout(location = 3) in vec4 aColor;
layout(location = 4) in vec2 aDepth;
layout(location = 5) in uvec2 aOwners;
out vec3 vColor;
out float vAcross;
out float vHalf;
void main() {
  float end = float(gl_VertexID & 1);
  float side = float((gl_VertexID >> 1) & 1) * 2. - 1.;
  float width = mix(aStyle.x, aStyle.y, end) * 16. * uCamera.z;
  float thin = .95 * uPixel;
  float half_ = max(width, thin) * .5;
  float edge = half_ + .8;
  vec2 joint = mix(aJoints.xy, aJoints.zw, end) * 2.;
  vec2 p = place(mix(aEnds.xy, aEnds.zw, end), mix(aDepth.x, aDepth.y, end));
  gl_Position = toClip(p + joint * side * edge);
  vAcross = side * edge;
  vHalf = half_;
  /* A line thinner than a pixel gets less light instead of less width, or it would break into dashes. */
  float cover = clamp(width / thin, .3, 1.);
  float light = min(lightOf(aOwners.x), lightOf(aOwners.y));
  vColor = aColor.rgb * mix(aStyle.z, aStyle.w, end) * cover * light * uFade;
}`;

export const LINE_FRAGMENT = `#version 300 es
precision mediump float;
in vec3 vColor;
in float vAcross;
in float vHalf;
out vec4 color;
void main() {
  float across = abs(vAcross);
  float inside = smoothstep(vHalf + .8, vHalf - .8, across);
  float round_ = 1. - .72 * smoothstep(.0, 1., across / max(vHalf, 1.6));
  color = vec4(min(vColor * inside * round_, vec3(1.)), 1.);
}`;

/** Dust and the heads of the sparks. A shape of 0 is a small star, 1 a wide blur, 2 a spark. */
export const DOT_VERTEX = `${COMMON}
layout(location = 0) in vec4 aPlace;
layout(location = 1) in vec4 aColor;
layout(location = 2) in float aDepth;
out vec2 vAt;
out vec3 vColor;
out float vShape;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1) * 2. - 1.;
  float zoom = aPlace.w > 1.5 ? pow(uCamera.z / uPixel, .5) * uPixel : pow(uCamera.z / uPixel, .7) * uPixel;
  float reach = max(aPlace.z * zoom, .8 * uPixel) * 3.;
  gl_Position = toClip(place(aPlace.xy, aDepth) + corner * reach);
  vAt = corner * 3.;
  vShape = aPlace.w;
  vColor = aColor.rgb * aColor.a * uFade;
}`;

export const DOT_FRAGMENT = `#version 300 es
precision mediump float;
in vec2 vAt;
in vec3 vColor;
in float vShape;
out vec4 color;
void main() {
  float r = length(vAt);
  float rim = smoothstep(3., 1.8, r);
  float star = exp(-r * r * 2.2) + .22 * exp(-r * 1.5);
  float blur = exp(-r * r * .8);
  float spark = exp(-r * r * 5.) * 1.7 + .5 * exp(-r * 1.6);
  float light = vShape > 1.5 ? spark : mix(star, blur, vShape);
  color = vec4(min(vColor * light * rim, vec3(1.)), 1.);
}`;

const NOISE = `
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}`;

export const NODE_REACH = 6.5;

export const NODE_VERTEX = `${COMMON}
layout(location = 0) in vec4 aPlace;
layout(location = 1) in vec4 aColor;
layout(location = 2) in float aDepth;
uniform float uTime;
uniform int uChosen;
out vec2 vAt;
out vec3 vColor;
out float vSeed;
out float vRoot;
out float vLight;
out float vChosen;
out float vRadius;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1) * 2. - 1.;
  /* Bodies shrink more slowly than the map, so they stay visible and can be hit from far away. */
  float zoom = pow(uCamera.z / uPixel, .72) * uPixel;
  float breath = 1. + .035 * sin(uTime * (.7 + aPlace.w * .5) + aPlace.w * 40.);
  vRadius = max(aPlace.z * zoom * breath, 1.6 * uPixel);
  vAt = corner * ${NODE_REACH.toFixed(1)};
  gl_Position = toClip(place(aPlace.xy, aDepth) + vAt * vRadius);
  vColor = aColor.rgb;
  vSeed = aPlace.w * 61.;
  vRoot = aPlace.z > 18. ? 1. : 0.;
  vLight = aColor.a * lightOf(uint(gl_InstanceID)) * uFade;
  vChosen = gl_InstanceID == uChosen ? 1. : 0.;
}`;

export const NODE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vAt;
in vec3 vColor;
in float vSeed;
in float vRoot;
in float vLight;
in float vChosen;
in float vRadius;
uniform float uPixel;
out vec4 color;
${NOISE}
void main() {
  float r = length(vAt);
  if (r > ${NODE_REACH.toFixed(1)}) discard;
  /* Noise around a circle, not along an angle, so there is no seam where the angle starts again. */
  vec2 way = vAt / max(r, 1e-4);
  float lobes = noise(way * 2.3 + vSeed) * .62 + noise(way * 5.2 + vSeed * 1.7) * .38;
  float grain = noise(vAt * 3.1 + vSeed * 2.3);
  float rim = smoothstep(${NODE_REACH.toFixed(1)}, ${(NODE_REACH * 0.55).toFixed(2)}, r);
  vec3 light;
  if (vRoot > .5) {
    float edge = .95 + 1.15 * lobes;
    float petals = smoothstep(edge, edge * .8, r) * (.3 + .55 * grain);
    float rays = pow(noise(way * 11. + 3.) * .6 + noise(way * 23. + 9.) * .4, 2.6) * exp(-r * .7) * 1.35;
    float core = smoothstep(.98, .42, r + (lobes - .5) * .3);
    float halo = exp(-r * r * .8) * .4 + exp(-r * .8) * .3 + exp(-r * r * .1) * .22;
    vec3 deep = mix(vColor, vColor * vColor, .55);
    light = deep * (petals + halo) + vColor * rays + vec3(1.) * core;
  } else {
    float edge = .62 + 1.35 * lobes;
    float body = smoothstep(edge, edge * .72, r) * (.55 + .5 * grain);
    float core = exp(-r * r * 4.2);
    float halo = exp(-r * 1.2) * .42 + exp(-r * r * .16) * .24;
    light = vColor * (body * .9 + halo) + vec3(1.) * core;
  }
  float ring = vChosen * smoothstep(1.5 * uPixel, .5 * uPixel, abs(r - 2.55) * vRadius) * .85;
  color = vec4(min(light * rim * vLight + mix(vColor, vec3(1.), .5) * ring, vec3(1.)), 1.);
}`;

const FULL_VIEW = `#version 300 es
precision highp float;
out vec2 vAt;
void main() {
  vec2 q = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  vAt = q;
  gl_Position = vec4(q * 2. - 1., 0., 1.);
}`;

/** Drawn once per graph into a small texture. Stores square roots, which keeps the dark colours free of bands. */
export const NEBULA_VERTEX = FULL_VIEW;
export const NEBULA_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vAt;
uniform vec4 uArea;
uniform vec3 uClouds[${NEBULA_LIMIT}];
uniform vec3 uColors[${NEBULA_LIMIT}];
uniform int uCount;
out vec4 color;
${NOISE}
float cloud(vec2 p) {
  float sum = 0.;
  float size = .5;
  /* Each layer is turned, or the grid behind the noise would show as straight edges. */
  for (int i = 0; i < 5; i++) { sum += noise(p) * size; p = mat2(.8, .6, -.6, .8) * p * 2.03 + 17.; size *= .5; }
  return sum;
}
void main() {
  vec2 world = mix(uArea.xy, uArea.zw, vAt);
  vec2 p = mat2(.88, .475, -.475, .88) * world / 420.;
  vec2 warp = vec2(cloud(p + 3.1), cloud(p + 9.7)) - .5;
  vec3 light = vec3(0.);
  for (int i = 0; i < uCount; i++) {
    float d = length(world + warp * 420. - uClouds[i].xy) / uClouds[i].z;
    float mist = cloud(p * 1.35 + warp * 1.6 + float(i) * 7.3);
    light += uColors[i] * exp(-d * d * 1.15) * (.16 + .84 * smoothstep(.2, .8, mist));
  }
  vec2 rim = smoothstep(vec2(0.), vec2(.22), vAt) * smoothstep(vec2(1.), vec2(.78), vAt);
  color = vec4(sqrt(light * rim.x * rim.y), 1.);
}`;

export const SKY_VERTEX = FULL_VIEW;
export const SKY_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vAt;
uniform vec2 uView;
uniform vec3 uCamera;
uniform vec2 uTilt;
uniform vec4 uArea;
uniform vec3 uBackground;
uniform sampler2D uNebula;
out vec4 color;
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
void main() {
  vec2 world = (vAt - .5) * vec2(1., -1.) * uView / uCamera.z + uCamera.xy + uTilt * 30.;
  vec2 at = (world - uArea.xy) / (uArea.zw - uArea.xy);
  vec3 light = vec3(0.);
  if (all(greaterThan(at, vec2(0.))) && all(lessThan(at, vec2(1.)))) light = texture(uNebula, at).rgb;
  /* Steps between dark colours are visible on most screens. A dither hides them. */
  color = vec4(uBackground + light * light + (hash(gl_FragCoord.xy) - .5) / 255. * 2., 1.);
}`;
