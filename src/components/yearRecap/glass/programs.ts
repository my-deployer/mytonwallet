import blurFragment from './shaders/blur.frag?raw';
import bodyFragment from './shaders/body.frag?raw';
import body from './shaders/body.glsl?raw';
import bodyVertex from './shaders/body.vert?raw';
import common from './shaders/common.glsl?raw';
import drift from './shaders/drift.glsl?raw';
import figureFragment from './shaders/figure.frag?raw';
import figure from './shaders/figure.glsl?raw';
import figureVertex from './shaders/figure.vert?raw';
import flake from './shaders/flake.glsl?raw';
import grainFragment from './shaders/grain.frag?raw';
import hash from './shaders/hash.glsl?raw';
import lightFragment from './shaders/light.frag?raw';
import lightVertex from './shaders/light.vert?raw';
import lineFragment from './shaders/line.frag?raw';
import lineVertex from './shaders/line.vert?raw';
import matt from './shaders/matt.glsl?raw';
import needlesFragment from './shaders/needles.frag?raw';
import needlesVertex from './shaders/needles.vert?raw';
import reuseFragment from './shaders/reuse.frag?raw';
import shadeFragment from './shaders/shade.frag?raw';
import sheetVertex from './shaders/sheet.vert?raw';
import skyFragment from './shaders/sky.frag?raw';
import sky from './shaders/sky.glsl?raw';
import skyVertex from './shaders/sky.vert?raw';
import stage from './shaders/stage.glsl?raw';
import sunMapFragment from './shaders/sunMap.frag?raw';
import sunMapVertex from './shaders/sunMap.vert?raw';

export interface GlassProgram {
  program: WebGLProgram;
  getLocation: (name: string) => WebGLUniformLocation | null;
}

export type GlassProgramName = keyof typeof SOURCES;

const VERSION = '#version 300 es';
/** The parts of the vertex shader and of the fragment one */
const SOURCES = {
  sky: [[stage, skyVertex], [stage, sky, skyFragment]],
  body: [[stage, body, drift, bodyVertex], [stage, body, sky, hash, drift, matt, bodyFragment]],
  solid: [[stage, body, drift, bodyVertex], ['#define SOLID', stage, body, sky, hash, drift, matt, bodyFragment]],
  reuse: [[stage, body, drift, bodyVertex], [stage, body, sky, reuseFragment]],
  needles: [[stage, body, matt, needlesVertex], [stage, body, matt, needlesFragment]],
  figure: [[stage, figure, figureVertex], [stage, figure, figureFragment]],
  light: [[stage, lightVertex], [stage, flake, lightFragment]],
  line: [[stage, lineVertex], [stage, lineFragment]],
  grain: [[sheetVertex], [hash, flake, grainFragment]],
  shade: [[stage, body, drift, bodyVertex], [body, shadeFragment]],
  blur: [[sheetVertex], [blurFragment]],
  sunMap: [[stage, body, sunMapVertex], [sunMapFragment]],
} satisfies Record<string, [string[], string[]]>;

/** The places of the uniform blocks */
export const BLOCK_BINDINGS = { Stage: 0, Body: 1, Figure: 2 };

/** Sends all the programs to the driver, which compiles them side by side while the page goes on */
export function compilePrograms(gl: WebGL2RenderingContext) {
  const extension = gl.getExtension('KHR_parallel_shader_compile') as {
    COMPLETION_STATUS_KHR: GLenum;
  } | null;
  const pending = Object.entries(SOURCES).map(([name, [vertex, fragment]]) => {
    const program = gl.createProgram();
    const shaders = ([[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const).map(([type, parts]) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, [VERSION, common, ...parts].join('\n'));
      gl.compileShader(shader);
      gl.attachShader(program, shader);

      return shader;
    });
    gl.linkProgram(program);

    return { name, program, shaders };
  });

  const getIsReady = extension ? () => pending.every(({ program }) => (
    gl.getProgramParameter(program, extension.COMPLETION_STATUS_KHR)
  )) : undefined;
  // Waits for those that are not ready
  const finish = () => Object.fromEntries(pending.map(({ name, program, shaders }) => {
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = [...shaders.map((shader) => gl.getShaderInfoLog(shader)), gl.getProgramInfoLog(program)];
      throw new Error(`Shader ${name} failed: ${log.filter(Boolean).join('\n')}`);
    }
    shaders.forEach((shader) => gl.deleteShader(shader));

    Object.entries(BLOCK_BINDINGS).forEach(([block, binding]) => {
      const index = gl.getUniformBlockIndex(program, block);
      if (index !== gl.INVALID_INDEX) gl.uniformBlockBinding(program, index, binding);
    });

    const locations = new Map<string, WebGLUniformLocation | null>();
    const getLocation = (uniform: string) => {
      if (!locations.has(uniform)) locations.set(uniform, gl.getUniformLocation(program, uniform));

      return locations.get(uniform)!;
    };

    return [name, { program, getLocation }];
  })) as Record<GlassProgramName, GlassProgram>;

  return { getIsReady, finish };
}
