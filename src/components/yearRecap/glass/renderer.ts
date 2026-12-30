/* eslint-disable no-null/no-null */
import type { GlassBody, GlassFigures, GlassFrame, GlassLight, GlassLine, GlassPicture } from './frame';
import type { Vec3 } from './math';
import type { GlassMesh } from './mesh';
import type { GlassProgram, GlassProgramName } from './programs';
import type { GlassShape } from './typesetter';

import { EYE_DISTANCE, getLightNumber } from './frame';
import { findLevel } from './levels';
import {
  cross3, dot2, invertRotation, normalize3, rotate, scale3, subtract2, subtract3,
} from './math';
import { getSeenParts } from './mesh';
import { BLOCK_BINDINGS, compilePrograms } from './programs';
import { createRelief } from './relief';
import { GRAINS, SURFACES } from './surfaces';

export interface Stage {
  /** The screen's size and the middle of the artwork's area on it, y down, all in points of the board */
  width: number;
  height: number;
  originX: number;
  originY: number;
  /** How high over the origin the light behind the artwork stands */
  haloHeight: number;
  /** Where the page's text starts on the screen, if there is one */
  copyTop?: number;
  /** Points of the board in a point of the text, which is as large on all boards */
  copyScale: number;
  /** How much of everything but the sky shows */
  contentAlpha: number;
}

interface Target {
  framebuffer: WebGLFramebuffer | null;
  width: number;
  height: number;
}

interface PictureTarget extends Target {
  texture: WebGLTexture;
}

/** The colors of the solid bodies, one for each pixel, and their depths */
interface SolidTarget extends PictureTarget {
  depths: WebGLTexture;
}

/** An item with the places of its numbers in the buffer of uniforms */
type PlacedItem = { kind: 'body'; body: GlassBody; slot: number }
  | { kind: 'figures'; figures: GlassFigures; slot: number }
  | { kind: 'lights'; lights: GlassLight[] } | { kind: 'line'; line: GlassLine };

/** Slices that make up the sides of a raised figure */
const FIGURE_SLICES = 7;
/** How steep the rounded edges of raised figures are */
const FIGURE_RELIEF = 3.4;
/** Pairs of a lamp's place and color that the shader takes */
const LAMP_COUNT = 4;
/** The colors of the sky from the top of the screen to its bottom, and of the light behind the artwork */
const SKY: Vec3[] = [[0.098, 0.334, 0.76], [0.122, 0.334, 0.80], [0.154, 0.264, 0.788], [0.12, 0.186, 0.652]];
const SKY_LIGHT: Vec3 = [0.328, 0.56, 1];
/** Toward the sun; the shader has the same one */
const SUN = normalize3([-0.41, 0.76, 0.51]);
/**
 * How far from the artwork's middle things are that cast shadows, in points, and the side of the map of shadows, in
 * pixels
 */
const SUN_REACH = 460;
const SUN_MAP_SIDE = 1024;
const GRAIN_SIDE = 512;
const GRAIN_ANISOTROPY = 4;
/**
 * How many points of the screen a pixel of the shade takes, and how far apart two samples of its blur are, in its
 * pixels
 */
const SHADE_STEP = 4;
const SHADE_BLUR = 1.3;
const PICTURE_SAMPLES = 4;
/**
 * How far from its place a surface can be drawn: in pixels to the viewer, in points for the wide blur of the shade and
 * for the sun, whose map has a pixel for a point
 */
const TOLERANCES = { viewer: 0.5, shade: 4, sun: 0.6 };

const CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  alpha: false, antialias: true, powerPreference: 'high-performance',
};
const WHITE: Vec3 = [1, 1, 1];
/** The sides of figures away from the lamp */
const FIGURE_DARK: Vec3 = [0.62, 0.75, 0.98];

const FLOAT_SIZE = 4;
/**
 * The numbers of the stage, and those between the uniforms of two bodies or glyphs, as far apart as any device needs
 */
const STAGE_LENGTH = 84;
const SLOT_LENGTH = 64;
const BODY_LENGTH = 52;
const FIGURE_LENGTH = 32;
const LIGHT_LENGTH = 12;
const LINE_LENGTH = 5;

/** The places of textures */
const PICTURE_UNIT = 0;
const GRAINS_UNIT = 1;
const SUN_DEPTH_UNIT = 2;
const SUN_MAP_UNIT = 3;
const COLORS_UNIT = 4;
const DEPTHS_UNIT = 5;

/** Draws the recap's matte bodies and their shadows with WebGL 2 */
export class GlassRenderer {
  private readonly gl: WebGL2RenderingContext;
  private programs!: Record<GlassProgramName, GlassProgram>;
  /** Until the programs are ready */
  private compilation?: ReturnType<typeof compilePrograms>;
  private readonly meshes = new WeakMap<GlassMesh, WebGLVertexArrayObject>();
  private readonly textures = new WeakMap<object, WebGLTexture>();
  private readonly reliefs = new WeakMap<GlassShape, WebGLTexture>();
  private readonly emptyPicture: WebGLTexture;
  private readonly emptyArray: WebGLVertexArrayObject;
  private readonly lightArray: WebGLVertexArrayObject;
  private readonly lineArray: WebGLVertexArrayObject;
  private readonly lightBuffer: WebGLBuffer;
  private readonly lineBuffer: WebGLBuffer;
  /** The device draws without a GPU, too slowly for an animation */
  readonly isSlow: boolean;
  private readonly anisotropy?: EXT_texture_filter_anisotropic;
  private readonly stageBuffer: WebGLBuffer;
  private readonly slotBuffer: WebGLBuffer;
  private readonly sunMap: Target;
  private readonly stageNumbers = new Float32Array(STAGE_LENGTH);
  private slotNumbers = new Float32Array(SLOT_LENGTH * 64);
  /** The silhouettes of the bodies, and the same number of pixels to blur them with */
  private shades?: [PictureTarget, PictureTarget];
  private solids?: SolidTarget;
  /** How many pixels of the canvas a point of the board takes */
  private pixelRatio = 1;

  constructor(readonly canvas: HTMLCanvasElement) {
    const quickContext = canvas.getContext('webgl2', { ...CONTEXT_ATTRIBUTES, failIfMajorPerformanceCaveat: true });
    const gl = quickContext ?? canvas.getContext('webgl2', CONTEXT_ATTRIBUTES);
    if (!gl) throw new Error('WebGL 2 unavailable');

    this.gl = gl;
    this.isSlow = !quickContext;
    // Before the programs, as the answer comes after all that has been sent to the driver
    this.anisotropy = gl.getExtension('EXT_texture_filter_anisotropic') ?? undefined;
    this.compilation = compilePrograms(gl);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.frontFace(gl.CCW);
    gl.cullFace(gl.BACK);
    gl.depthFunc(gl.LEQUAL);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    this.stageBuffer = gl.createBuffer();
    this.slotBuffer = gl.createBuffer();
    this.lightBuffer = gl.createBuffer();
    this.lineBuffer = gl.createBuffer();
    this.emptyArray = gl.createVertexArray();
    this.lightArray = this.createArray(this.lightBuffer, [4, 4, 4], 1);
    this.lineArray = this.createArray(this.lineBuffer, [4, 1]);
    this.emptyPicture = this.createTexture(new ImageData(1, 1));
    this.sunMap = this.createSunMap();
    // A driver that does not tell when it is done is better waited for before the window starts to fly
    if (!this.compilation.getIsReady) this.prepare();
  }

  /** Whether it can draw without waiting for the driver, which compiles the programs for longer than a frame */
  getIsReady() {
    return !this.compilation?.getIsReady || this.compilation.getIsReady();
  }

  /** Makes the first frame possible. Fails if the device does not take the programs. */
  prepare() {
    if (!this.compilation) return;

    this.programs = this.compilation.finish();
    this.compilation = undefined;
    this.createGrains();
    this.connectTextures();
  }

  /** Marks the end of the work sent to the device so far, by the page as well, and tells whether it has come to it */
  markWork() {
    const { gl } = this;
    const mark = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();

    return () => !mark || gl.getSyncParameter(mark, gl.SYNC_STATUS) !== gl.UNSIGNALED;
  }

  get isLost() {
    return this.gl.isContextLost();
  }

  /** Frees what the GPU holds. Nothing can be drawn after that. */
  destroy() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  /** Frees all that has the size of the canvas, until the next frame has it made anew */
  releaseCanvas() {
    this.canvas.width = this.canvas.height = 1;
    this.releaseShades();
    this.releaseSolids();
  }

  /** Draws `frame` on the canvas */
  draw(frame: GlassFrame, stage: Stage) {
    this.drawInto({ framebuffer: null, width: this.canvas.width, height: this.canvas.height }, frame, stage);
  }

  /** `frame` as a picture of a size of its own */
  createPicture(frame: GlassFrame, stage: Stage, width: number, height: number) {
    const { gl } = this;
    const [color, depth] = [gl.createRenderbuffer(), gl.createRenderbuffer()];
    const framebuffer = gl.createFramebuffer();
    const samples = Math.min(PICTURE_SAMPLES, gl.getParameter(gl.MAX_SAMPLES) as number);
    gl.bindRenderbuffer(gl.RENDERBUFFER, color);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, width, height);
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    this.drawInto({ framebuffer, width, height }, frame, stage);

    const resolved = this.createPictureTarget(width, height);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, resolved.framebuffer);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, resolved.framebuffer);
    const pixels = new Uint8ClampedArray(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    [framebuffer, resolved.framebuffer].forEach((target) => gl.deleteFramebuffer(target));
    [color, depth].forEach((buffer) => gl.deleteRenderbuffer(buffer));
    gl.deleteTexture(resolved.texture);
    if (gl.isContextLost()) throw new Error('WebGL context lost');

    // Its rows go from the bottom up
    const picture = new ImageData(width, height);
    const rowLength = width * 4;
    for (let row = 0; row < height; row++) {
      const start = (height - 1 - row) * rowLength;
      picture.data.set(pixels.subarray(start, start + rowLength), row * rowLength);
    }

    return picture;
  }

  // Passes

  private drawInto(target: Target, frame: GlassFrame, stage: Stage) {
    const { gl } = this;
    this.prepare();
    this.setStage(frame, stage);
    this.pixelRatio = target.width / stage.width;
    const items = this.placeItems(frame);
    const bodies = items.flatMap((item) => (item.kind === 'body' ? [item] : []));

    const [shade, shadeCopy] = this.getShades(stage);
    this.drawShade(shade, bodies);
    this.blur(shade, shadeCopy, SHADE_BLUR / shade.width, 0);
    this.blur(shadeCopy, shade, 0, SHADE_BLUR / shade.height);
    this.drawSunMap(bodies);
    this.drawSolids(this.getSolids(target), bodies);

    this.setTarget(target);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    this.drawSky(shade);
    for (const item of items) {
      switch (item.kind) {
        case 'body':
          this.drawBody(item.body, item.slot, stage.contentAlpha < 1);
          break;
        case 'figures':
          this.drawFigures(item.figures, item.slot);
          break;
        case 'lights':
          this.drawLights(item.lights);
          break;
        case 'line':
          this.drawLine(item.line);
          break;
      }
    }
    gl.bindVertexArray(null);
  }

  private setTarget({ framebuffer, width, height }: Target) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.viewport(0, 0, width, height);
  }

  /** The bodies' shapes in their own colors, which the air behind them takes on */
  private drawShade(target: PictureTarget, bodies: { body: GlassBody; slot: number }[]) {
    const { gl } = this;
    this.setTarget(target);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.enable(gl.CULL_FACE);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.programs.shade.program);
    for (const { body, slot } of bodies) {
      if (!body.surface.isClear) this.drawMesh(body, slot, 'shade');
    }
    gl.disable(gl.CULL_FACE);
  }

  private blur(source: PictureTarget, target: PictureTarget, stepX: number, stepY: number) {
    const { gl, programs: { blur } } = this;
    this.setTarget(target);
    gl.disable(gl.BLEND);
    gl.useProgram(blur.program);
    gl.uniform2f(blur.getLocation('u_step'), stepX, stepY);
    this.setPicture(source.texture);
    this.drawSheet();
  }

  /** What the sun reaches first */
  private drawSunMap(bodies: { body: GlassBody; slot: number }[]) {
    const { gl } = this;
    this.setTarget(this.sunMap);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.programs.sunMap.program);
    for (const { body, slot } of bodies) {
      if (!body.light && !body.noShadow) this.drawMesh(body, slot, 'sun');
    }
    gl.disable(gl.CULL_FACE);
  }

  /**
   * The colors of the solid bodies as they are seen, without smooth edges. Where the edges are smoothed, the browsers on
   * Apple's devices work out the color of every surface in a pixel, also of the hidden ones.
   */
  private drawSolids(target: SolidTarget, bodies: { body: GlassBody; slot: number }[]) {
    const { gl } = this;
    this.setTarget(target);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.programs.solid.program);
    // The nearest first, so that the others are hidden before their colors are worked out
    for (let index = bodies.length - 1; index >= 0; index--) {
      const { body, slot } = bodies[index];
      if (!getIsSolid(body)) continue;
      this.setPicture(body.picture ? this.getTexture(body.picture) : this.emptyPicture);
      this.drawMesh(body, slot);
    }
    gl.disable(gl.CULL_FACE);
    ([[COLORS_UNIT, target.texture], [DEPTHS_UNIT, target.depths]] as const).forEach(([unit, texture]) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    });
  }

  // Items

  private drawSky(shade: PictureTarget) {
    const { gl } = this;
    gl.disable(gl.BLEND);
    gl.depthMask(false);
    gl.useProgram(this.programs.sky.program);
    this.setPicture(shade.texture);
    this.drawSheet();
  }

  private drawBody(body: GlassBody, slot: number, isFading: boolean) {
    const { gl } = this;
    const { isClear } = body.surface;
    if (getIsSolid(body)) {
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.enable(gl.CULL_FACE);
      gl.useProgram(this.programs.reuse.program);
      this.drawMesh(body, slot);
      gl.disable(gl.CULL_FACE);
      return;
    }
    gl.depthMask(!isClear);
    if (isFading || isClear || (body.opacity ?? 1) < 1 || body.fade) gl.enable(gl.BLEND);
    else gl.disable(gl.BLEND);
    gl.enable(gl.CULL_FACE);
    gl.useProgram(this.programs[body.surface === SURFACES.needles ? 'needles' : 'body'].program);
    this.setPicture(body.picture ? this.getTexture(body.picture) : this.emptyPicture);
    this.drawMesh(body, slot);
    gl.disable(gl.CULL_FACE);
  }

  private drawFigures({ text, depth = 0 }: GlassFigures, firstSlot: number) {
    const { gl } = this;
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    gl.useProgram(this.programs.figure.program);
    gl.bindVertexArray(this.emptyArray);
    let slot = firstSlot;
    for (let layer = 0; layer < getLayers(depth).length; layer++) {
      for (const { shape } of text.glyphs) {
        this.setPicture(depth > 0 ? this.getRelief(shape) : this.getTexture(shape.canvas));
        this.setSlot(BLOCK_BINDINGS.Figure, slot, FIGURE_LENGTH);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        slot++;
      }
    }
  }

  private drawLights(lights: GlassLight[]) {
    const { gl } = this;
    const numbers = new Float32Array(lights.length * LIGHT_LENGTH);
    lights.forEach(({
      kind, position, size, color = WHITE, opacity = 1, turn = 0, time = 0, shape = 1,
    }, index) => {
      numbers.set([
        ...position, size / 2, ...color, opacity, getLightNumber(kind), turn, time, shape,
      ], index * LIGHT_LENGTH);
    });
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    gl.useProgram(this.programs.light.program);
    gl.bindVertexArray(this.lightArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lightBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, numbers, gl.DYNAMIC_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, lights.length);
  }

  private drawLine({
    points, width, color = WHITE, glow, opacity = 1, startOpacity = 1,
  }: GlassLine) {
    const { gl, programs: { line } } = this;
    const reach = width * 3.5;
    const last = points.length - 1;
    const numbers = new Float32Array(points.length * 2 * LINE_LENGTH);
    points.forEach(([x, y, z], index) => {
      const ahead = subtract3(points[Math.min(index + 1, last)], points[Math.max(index - 1, 0)]);
      const length = Math.hypot(ahead[0], ahead[1]);
      const side = [-ahead[1] / length * reach, ahead[0] / length * reach];
      [1, -1].forEach((direction, offset) => {
        numbers.set(
          [x + side[0] * direction, y + side[1] * direction, z, direction, index / last],
          (index * 2 + offset) * LINE_LENGTH,
        );
      });
    });
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    gl.useProgram(line.program);
    gl.uniform4f(line.getLocation('u_style'), width / 2 / reach, glow, opacity, startOpacity);
    gl.uniform3f(line.getLocation('u_color'), ...color);
    gl.bindVertexArray(this.lineArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, numbers, gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, points.length * 2);
  }

  /**
   * Leaves out what is on the body's far side from the viewer, unless it is drawn as the sun sees it, and takes no more
   * triangles than show
   */
  private drawMesh({ mesh, pose }: GlassBody, slot: number, view: 'viewer' | 'shade' | 'sun' = 'viewer') {
    const { gl } = this;
    this.setSlot(BLOCK_BINDINGS.Body, slot, BODY_LENGTH);
    gl.bindVertexArray(this.getMeshArray(mesh));
    const pixels = pose.scale * (view === 'viewer'
      ? this.pixelRatio * EYE_DISTANCE / (EYE_DISTANCE - pose.position[2])
      : 1);
    const level = findLevel(mesh.levels, TOLERANCES[view] / pixels);
    const parts = level ? [level] : view === 'sun'
      ? [{ start: 0, count: mesh.count }]
      : getSeenParts(mesh, rotate(invertRotation(pose.rotation), [0, 0, 1]));
    for (const { start, count } of parts) {
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, start * mesh.indices.BYTES_PER_ELEMENT);
    }
  }

  /** Covers the target */
  private drawSheet() {
    const { gl } = this;
    gl.bindVertexArray(this.emptyArray);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // Uniforms

  private setStage(frame: GlassFrame, stage: Stage) {
    const { gl, stageNumbers: numbers } = this;
    numbers.fill(0);
    numbers.set([stage.width, stage.height, stage.originX, stage.originY], 0);
    numbers.set([EYE_DISTANCE, 0, stage.contentAlpha], 4);
    numbers[8] = stage.haloHeight;
    numbers.set([stage.copyTop ?? 0, stage.copyScale], 12);
    SKY.forEach((color, index) => numbers.set([...color, 1], 16 + index * 4));
    numbers.set([...SKY_LIGHT, 1], 32);
    frame.lamps.slice(0, LAMP_COUNT).forEach(({
      position, reach, color, strength,
    }, index) => {
      numbers.set([...position, Math.max(reach, 1), ...color, strength], 36 + index * 8);
    });
    numbers.set(SUN_MATRIX, 68);
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.stageBuffer);
    gl.bufferData(gl.UNIFORM_BUFFER, numbers, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, BLOCK_BINDINGS.Stage, this.stageBuffer);
  }

  /**
   * Writes down the uniforms of all items that are seen, as one buffer for the whole frame is much faster than one for
   * each
   */
  private placeItems(frame: GlassFrame) {
    const { gl } = this;
    let count = 0;

    const takeSlot = () => {
      const slot = count;
      count++;
      if (count * SLOT_LENGTH > this.slotNumbers.length) {
        const numbers = new Float32Array(this.slotNumbers.length * 2);
        numbers.set(this.slotNumbers);
        this.slotNumbers = numbers;
      }

      return slot;
    };

    const items = frame.items.flatMap((item): PlacedItem[] => {
      if (item.kind === 'body') {
        if ((item.body.opacity ?? 1) <= 0 || item.body.pose.scale <= 0) return [];
        const slot = takeSlot();
        writeBody(this.slotNumbers, slot * SLOT_LENGTH, item.body);

        return [{ ...item, slot }];
      }
      if (item.kind === 'figures') {
        const { figures } = item;
        if ((figures.opacity ?? 1) <= 0 || figures.pose.scale <= 0) return [];
        const slot = count;
        for (const layer of getLayers(figures.depth ?? 0)) {
          for (const glyph of figures.text.glyphs) {
            // Taking a slot may replace the numbers
            const offset = takeSlot() * SLOT_LENGTH;
            writeFigure(this.slotNumbers, offset, figures, glyph.rect, glyph.opacity, layer);
          }
        }

        return [{ ...item, slot }];
      }
      if (item.kind === 'lights') return item.lights.length ? [item] : [];

      return item.line.points.length > 1 ? [item] : [];
    });
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.slotBuffer);
    gl.bufferData(gl.UNIFORM_BUFFER, this.slotNumbers.subarray(0, count * SLOT_LENGTH), gl.DYNAMIC_DRAW);

    return items;
  }

  private setSlot(binding: number, slot: number, length: number) {
    this.gl.bindBufferRange(
      this.gl.UNIFORM_BUFFER, binding, this.slotBuffer, slot * SLOT_LENGTH * FLOAT_SIZE, length * FLOAT_SIZE,
    );
  }

  // Resources

  private setPicture(texture: WebGLTexture) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + PICTURE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  }

  private getTexture(picture: GlassPicture) {
    let texture = this.textures.get(picture);
    if (!texture) {
      texture = this.createTexture(picture);
      this.textures.set(picture, texture);
    }

    return texture;
  }

  private getRelief(shape: GlassShape) {
    let texture = this.reliefs.get(shape);
    if (!texture) {
      const { gl } = this;
      const { width, height } = shape.canvas;
      const { levels } = createRelief(shape);
      texture = gl.createTexture();
      this.setPicture(texture);
      levels.forEach((numbers, level) => {
        gl.texImage2D(
          gl.TEXTURE_2D, level, gl.RGBA16F, Math.max(1, width >> level), Math.max(1, height >> level), 0,
          gl.RGBA, gl.FLOAT, numbers,
        );
      });
      this.setFilters(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.CLAMP_TO_EDGE);
      this.reliefs.set(shape, texture);
    }

    return texture;
  }

  private createTexture(source: TexImageSource) {
    const { gl } = this;
    const texture = gl.createTexture();
    this.setPicture(texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    // Smaller copies keep small text smooth
    gl.generateMipmap(gl.TEXTURE_2D);
    this.setFilters(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.CLAMP_TO_EDGE);

    return texture;
  }

  private setFilters(target: GLenum, minFilter: GLenum, wrap: GLenum) {
    const { gl } = this;
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, minFilter);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, minFilter === gl.NEAREST ? gl.NEAREST : gl.LINEAR);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrap);
  }

  private getMeshArray(mesh: GlassMesh) {
    let array = this.meshes.get(mesh);
    if (!array) {
      const { gl } = this;
      const vertices = gl.createBuffer();
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
      array = this.createArray(vertices, [3, 3]);
      gl.bindVertexArray(array);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
      this.meshes.set(mesh, array);
    }

    return array;
  }

  /** `sizes` are the numbers of each attribute, one attribute after another */
  private createArray(buffer: WebGLBuffer, sizes: number[], divisor = 0) {
    const { gl } = this;
    const array = gl.createVertexArray();
    const stride = sizes.reduce((sum, size) => sum + size, 0) * FLOAT_SIZE;
    let offset = 0;
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    sizes.forEach((size, location) => {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(location, divisor);
      offset += size * FLOAT_SIZE;
    });
    gl.bindVertexArray(null);

    return array;
  }

  private createPictureTarget(width: number, height: number): PictureTarget {
    const { gl } = this;
    const texture = gl.createTexture();
    this.setPicture(texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    this.setFilters(gl.TEXTURE_2D, gl.LINEAR, gl.CLAMP_TO_EDGE);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);

    return {
      framebuffer, texture, width, height,
    };
  }

  /** The two pictures of the shade, kept for the next frame of the same size */
  private getShades(stage: Stage) {
    const width = Math.max(1, Math.floor(stage.width / SHADE_STEP));
    const height = Math.max(1, Math.floor(stage.height / SHADE_STEP));
    if (this.shades?.[0].width !== width || this.shades[0].height !== height) {
      this.releaseShades();
      this.shades = [this.createPictureTarget(width, height), this.createPictureTarget(width, height)];
    }

    return this.shades;
  }

  private releaseShades() {
    this.shades?.forEach(({ framebuffer, texture }) => {
      this.gl.deleteFramebuffer(framebuffer);
      this.gl.deleteTexture(texture);
    });
    this.shades = undefined;
  }

  private releaseSolids() {
    if (!this.solids) return;

    this.gl.deleteFramebuffer(this.solids.framebuffer);
    [this.solids.texture, this.solids.depths].forEach((texture) => this.gl.deleteTexture(texture));
    this.solids = undefined;
  }

  private getSolids({ width, height }: Target) {
    const { gl } = this;
    if (this.solids?.width !== width || this.solids.height !== height) {
      this.releaseSolids();
      const target = this.createPictureTarget(width, height);
      const depths = gl.createTexture();
      this.setPicture(depths);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, width, height);
      this.setFilters(gl.TEXTURE_2D, gl.NEAREST, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depths, 0);
      this.solids = { ...target, depths };
    }

    return this.solids;
  }

  /** The same map is sampled in two ways: its depths as they are, and compared with one */
  private createSunMap(): Target {
    const { gl } = this;
    const texture = gl.createTexture();
    const [depths, comparison] = [gl.createSampler(), gl.createSampler()];
    ([[SUN_DEPTH_UNIT, depths, gl.NEAREST], [SUN_MAP_UNIT, comparison, gl.LINEAR]] as const)
      .forEach(([unit, sampler, filter]) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, filter);
        gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, filter);
        gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindSampler(unit, sampler);
      });
    gl.samplerParameteri(comparison, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.samplerParameteri(comparison, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT16, SUN_MAP_SIDE, SUN_MAP_SIDE);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);

    return { framebuffer, width: SUN_MAP_SIDE, height: SUN_MAP_SIDE };
  }

  /** A tile of every grain */
  private createGrains() {
    const { gl, programs: { grain } } = this;
    gl.activeTexture(gl.TEXTURE0 + GRAINS_UNIT);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, gl.createTexture());
    gl.texStorage3D(
      gl.TEXTURE_2D_ARRAY, Math.log2(GRAIN_SIDE) + 1, gl.RGBA8, GRAIN_SIDE, GRAIN_SIDE, GRAINS.length,
    );
    const texture = gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY) as WebGLTexture;
    const framebuffer = gl.createFramebuffer();
    this.setTarget({ framebuffer, width: GRAIN_SIDE, height: GRAIN_SIDE });
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(grain.program);
    GRAINS.forEach((_, index) => {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, 0, index);
      gl.uniform1i(grain.getLocation('u_kind'), index);
      this.drawSheet();
    });
    gl.deleteFramebuffer(framebuffer);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    this.setFilters(gl.TEXTURE_2D_ARRAY, gl.LINEAR_MIPMAP_LINEAR, gl.REPEAT);
    if (this.anisotropy) {
      gl.texParameterf(gl.TEXTURE_2D_ARRAY, this.anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, GRAIN_ANISOTROPY);
    }
  }

  private connectTextures() {
    const { gl } = this;
    const units = {
      u_shade: PICTURE_UNIT,
      u_picture: PICTURE_UNIT,
      u_glyph: PICTURE_UNIT,
      u_grains: GRAINS_UNIT,
      u_sunDepth: SUN_DEPTH_UNIT,
      u_sunMap: SUN_MAP_UNIT,
      u_colors: COLORS_UNIT,
      u_depths: DEPTHS_UNIT,
    };
    Object.values(this.programs).forEach(({ program, getLocation }) => {
      gl.useProgram(program);
      Object.entries(units).forEach(([name, unit]) => gl.uniform1i(getLocation(name), unit));
    });
  }
}

/** From a point to its place on the map of shadows, whose depth grows away from the sun, column by column */
const SUN_MATRIX = createSunMatrix();

function createSunMatrix() {
  const right = normalize3(cross3([0, 1, 0], SUN));
  const top = cross3(SUN, right);
  const depth = scale3(SUN, -0.5);

  return [
    ...[0, 1, 2].flatMap((axis) => [right[axis], top[axis], depth[axis], 0]).map((value) => value / SUN_REACH),
    0, 0, 0.5, 1,
  ];
}

/**
 * What a figure is made of from the lowest layer up, as `figure.glsl` takes it: every glyph's shadow lies under all the
 * glyphs, and their sides under all the faces
 */
function getLayers(depth: number) {
  if (depth <= 0) return FLAT_LAYERS;

  return RAISED_LAYERS;
}

const FLAT_LAYERS = [[2, 0, 0]];
const RAISED_LAYERS = [
  [0, 1, 0],
  ...Array.from({ length: FIGURE_SLICES }, (_, index) => [1, (FIGURE_SLICES - index) / FIGURE_SLICES, 0]),
  [2, 0, FIGURE_RELIEF],
];

/** Hides all that is behind it, whether it is there as a whole or fades with the whole artwork */
function getIsSolid({ surface, opacity = 1, fade }: GlassBody) {
  return opacity >= 1 && !fade && !surface.isClear && surface !== SURFACES.needles;
}

function writeBody(target: Float32Array, offset: number, {
  mesh, pose, tint, surface, stretch = [0, 0, 0], opacity = 1, light = 0, restScale = pose.scale, picture, fade,
}: GlassBody) {
  const reach = (mesh.reach + Math.max(stretch[0], stretch[1]) / 2) * pose.scale;
  pose.writeMatrix(target, offset);
  target.set([...stretch, pose.scale], offset + 16);
  target.set([...tint.light, 0], offset + 20);
  target.set([...tint.dark, reach], offset + 24);
  target.set([...tint.edge, opacity], offset + 28);
  target.set([...pose.position, picture ? 1 : 0], offset + 32);
  target.set([light, (offset / SLOT_LENGTH % 255 + 1) / 255, surface.sheen, surface.finish], offset + 36);
  target.set([surface.grain, restScale / pose.scale / surface.tile, surface.relief, surface.tone], offset + 40);
  target.set([surface.softness, surface.folds, surface.wrap, surface.drift], offset + 44);
  if (fade) {
    const way = subtract2(fade.end, fade.start);
    const square = dot2(way, way);
    target.set([way[0] / square, way[1] / square, -dot2(fade.start, way) / square, fade.opacity], offset + 48);
  } else {
    target.set([0, 0, 1, 1], offset + 48);
  }
}

function writeFigure(target: Float32Array, offset: number, {
  pose, light = WHITE, dark = FIGURE_DARK, depth = 0, opacity = 1,
}: GlassFigures, rect: number[], glyphOpacity: number, layer: number[]) {
  pose.writeMatrix(target, offset);
  target.set(rect, offset + 16);
  target.set([...light, opacity * glyphOpacity], offset + 20);
  target.set([...dark, depth], offset + 24);
  target.set([...layer, 0], offset + 28);
}
