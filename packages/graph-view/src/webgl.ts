import type { Camera, Size } from './camera.ts';
import { LINE_STRIDE, type LineBuffer } from './lines.ts';
import type { Palette } from './palette.ts';
import { DOT_FLOATS, type Scene } from './scene.ts';
import {
  DOT_FRAGMENT,
  DOT_VERTEX,
  LINE_FRAGMENT,
  LINE_VERTEX,
  NEBULA_FRAGMENT,
  NEBULA_VERTEX,
  NODE_FRAGMENT,
  NODE_VERTEX,
  SKY_FRAGMENT,
  SKY_VERTEX,
} from './shaders.ts';

export interface Frame {
  camera: Camera;
  /** Device pixels per CSS pixel. */
  pixelRatio: number;
  seconds: number;
  tilt: readonly [number, number];
  /** 0 to 1, for the moment a new map appears. */
  fade: number;
  chosen: number;
  /** One byte per node: 100 is normal light. */
  light: Uint8Array;
  sparkTails: LineBuffer;
  sparkHeads: { data: Float32Array; count: number };
}

export interface WebglRenderer {
  setScene(scene: Scene, palette: Palette): void;
  resize(size: Size, pixelRatio: number): void;
  draw(frame: Frame): void;
  dispose(): void;
}

const LIGHT_WIDTH = 256;
const NEBULA_SIZE = 512;
const NEBULA_MARGIN = 900;

/** Null when the browser has no WebGL2 on a real graphics card: software rendering of this scene takes seconds per frame. */
export const createWebglRenderer = (canvas: HTMLCanvasElement): WebglRenderer | null => {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: 'high-performance',
    failIfMajorPerformanceCaveat: true,
  });
  if (!gl) return null;

  const link = (vertex: string, fragment: string) => {
    const program = gl.createProgram();
    const shaders = ([[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const).map(([type, source]) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      return shader;
    });
    gl.linkProgram(program);
    const check = (): void => {
      // A lost context also reports failure. That is not a bug in the shader, and the restore event handles it.
      if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
        throw new Error(`Graph shader: ${shaders.map(shader => gl.getShaderInfoLog(shader)).join('\n')}${gl.getProgramInfoLog(program)}`);
      }
      for (const shader of shaders) gl.deleteShader(shader);
    };
    const places = new Map<string, WebGLUniformLocation | null>();
    const at = (name: string): WebGLUniformLocation | null => {
      if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name));
      return places.get(name)!;
    };
    return { program, at, check };
  };
  type Program = ReturnType<typeof link>;

  const programs = {
    line: link(LINE_VERTEX, LINE_FRAGMENT),
    dot: link(DOT_VERTEX, DOT_FRAGMENT),
    node: link(NODE_VERTEX, NODE_FRAGMENT),
    nebula: link(NEBULA_VERTEX, NEBULA_FRAGMENT),
    sky: link(SKY_VERTEX, SKY_FRAGMENT),
  };
  // Asking for a result waits for it. Asking only after all five have started lets the driver build them side by side.
  for (const { check } of Object.values(programs)) check();

  interface Mesh {
    vao: WebGLVertexArrayObject;
    buffer: WebGLBuffer;
    count: number;
  }
  const mesh = (describe: () => void): Mesh => {
    const [vao, buffer] = [gl.createVertexArray(), gl.createBuffer()];
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    describe();
    return { vao, buffer, count: 0 };
  };
  const attribute = (location: number, size: number, type: number, normalized: boolean, stride: number, offset: number): void => {
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, type, normalized, stride, offset);
    gl.vertexAttribDivisor(location, 1);
  };
  const describeLines = (): void => {
    attribute(0, 4, gl.FLOAT, false, LINE_STRIDE, 0);
    attribute(1, 4, gl.SHORT, true, LINE_STRIDE, 16);
    attribute(2, 4, gl.UNSIGNED_SHORT, true, LINE_STRIDE, 24);
    attribute(3, 4, gl.UNSIGNED_BYTE, true, LINE_STRIDE, 32);
    attribute(4, 2, gl.SHORT, true, LINE_STRIDE, 36);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribIPointer(5, 2, gl.UNSIGNED_SHORT, LINE_STRIDE, 40);
    gl.vertexAttribDivisor(5, 1);
  };
  const describeDots = (): void => {
    const stride = DOT_FLOATS * 4;
    attribute(0, 4, gl.FLOAT, false, stride, 0);
    attribute(1, 4, gl.FLOAT, false, stride, 16);
    attribute(2, 1, gl.FLOAT, false, stride, 32);
  };
  const lines = mesh(describeLines);
  const tails = mesh(describeLines);
  const dust = mesh(describeDots);
  const heads = mesh(describeDots);
  const nodes = mesh(describeDots);
  const nothing = gl.createVertexArray();

  const fill = (target: Mesh, data: ArrayBufferView<ArrayBuffer>, count: number, usage: number): void => {
    gl.bindBuffer(gl.ARRAY_BUFFER, target.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    target.count = count;
  };
  const texture = (filter: number): WebGLTexture => {
    const created = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, created);
    for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) {
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    }
    return created;
  };
  const lightTexture = texture(gl.NEAREST);
  const nebulaTexture = texture(gl.LINEAR);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, NEBULA_SIZE, NEBULA_SIZE);
  const nebulaTarget = gl.createFramebuffer();
  let area: readonly [number, number, number, number] = [-1, -1, 1, 1];
  let background: readonly [number, number, number] = [0, 0, 0];
  let lightRows = 0;

  const drawNebula = (scene: Scene): void => {
    const { minX, minY, maxX, maxY } = scene.bounds;
    area = [minX - NEBULA_MARGIN, minY - NEBULA_MARGIN, maxX + NEBULA_MARGIN, maxY + NEBULA_MARGIN];
    gl.bindFramebuffer(gl.FRAMEBUFFER, nebulaTarget);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, nebulaTexture, 0);
    gl.viewport(0, 0, NEBULA_SIZE, NEBULA_SIZE);
    gl.disable(gl.BLEND);
    const { program, at } = programs.nebula;
    gl.useProgram(program);
    gl.uniform4f(at('uArea'), ...area);
    gl.uniform1i(at('uCount'), scene.nebulas.length);
    if (scene.nebulas.length) {
      gl.uniform3fv(at('uClouds'), scene.nebulas.flatMap(({ x, y, radius }) => [x, y, radius]));
      gl.uniform3fv(at('uColors'), scene.nebulas.flatMap(({ color }) => [...color]));
    }
    gl.bindVertexArray(nothing);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  return {
    setScene: (scene, palette) => {
      background = palette.background;
      fill(lines, new Uint8Array(scene.lines.data, 0, scene.lines.count * LINE_STRIDE), scene.lines.count, gl.STATIC_DRAW);
      fill(dust, scene.dust as Float32Array<ArrayBuffer>, scene.dust.length / DOT_FLOATS, gl.STATIC_DRAW);
      fill(nodes, scene.nodes as Float32Array<ArrayBuffer>, scene.nodes.length / DOT_FLOATS, gl.STATIC_DRAW);
      lightRows = Math.max(1, Math.ceil(nodes.count / LIGHT_WIDTH));
      drawNebula(scene);
    },
    resize: ({ width, height }, pixelRatio) => {
      const [w, h] = [Math.max(1, Math.round(width * pixelRatio)), Math.max(1, Math.round(height * pixelRatio))];
      // Setting the same size again would still clear the picture.
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
    },
    draw: ({ camera, pixelRatio, seconds, tilt, fade, chosen, light, sparkTails, sparkHeads }) => {
      const zoom = camera.zoom * pixelRatio;
      const use = ({ program, at }: Program): Program['at'] => {
        gl.useProgram(program);
        gl.uniform2f(at('uView'), canvas.width, canvas.height);
        gl.uniform3f(at('uCamera'), camera.x, camera.y, zoom);
        gl.uniform2f(at('uTilt'), ...tilt);
        gl.uniform1f(at('uPixel'), pixelRatio);
        gl.uniform1f(at('uFade'), fade);
        gl.uniform1i(at('uLight'), 0);
        return at;
      };
      const drawMesh = ({ vao, count }: Mesh): void => {
        if (!count) return;
        gl.bindVertexArray(vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      };

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, nebulaTexture);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, lightTexture);
      if (lightRows) {
        const padded = new Uint8Array(LIGHT_WIDTH * lightRows);
        padded.set(light.subarray(0, padded.length));
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, LIGHT_WIDTH, lightRows, 0, gl.RED, gl.UNSIGNED_BYTE, padded);
      }

      gl.disable(gl.BLEND);
      const sky = use(programs.sky);
      gl.uniform4f(sky('uArea'), ...area);
      gl.uniform3f(sky('uBackground'), ...background);
      gl.uniform1i(sky('uNebula'), 1);
      gl.bindVertexArray(nothing);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // "Screen" blending: each layer adds light only to what is still dark. Plain addition burns busy places out to white.
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
      use(programs.dot);
      drawMesh(dust);
      use(programs.line);
      drawMesh(lines);
      if (sparkTails.count) {
        fill(tails, new Uint8Array(sparkTails.data, 0, sparkTails.count * LINE_STRIDE), sparkTails.count, gl.DYNAMIC_DRAW);
        drawMesh(tails);
      }
      const node = use(programs.node);
      gl.uniform1f(node('uTime'), seconds);
      gl.uniform1i(node('uChosen'), chosen);
      drawMesh(nodes);
      if (sparkHeads.count) {
        fill(heads, sparkHeads.data.subarray(0, sparkHeads.count * DOT_FLOATS) as Float32Array<ArrayBuffer>, sparkHeads.count, gl.DYNAMIC_DRAW);
        use(programs.dot);
        drawMesh(heads);
      }
    },
    dispose: () => {
      for (const { program } of Object.values(programs)) gl.deleteProgram(program);
      for (const { vao, buffer } of [lines, tails, dust, heads, nodes]) {
        gl.deleteVertexArray(vao);
        gl.deleteBuffer(buffer);
      }
      gl.deleteVertexArray(nothing);
      gl.deleteTexture(lightTexture);
      gl.deleteTexture(nebulaTexture);
      gl.deleteFramebuffer(nebulaTarget);
      // Browsers allow only a few contexts at a time, and they wait for garbage collection to free one.
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
};
