interface GlassFont {
  family: string;
  weight: number;
  /** Between two letters, in ems */
  letterSpacing?: number;
}

/** What the texts are set in, each at any size */
export interface GlassFonts {
  number: GlassFont;
  /** Of texts as large as the numbers */
  title: GlassFont;
  /** Of the small titles over the numbers */
  label: GlassFont;
  /** Of a list's rows, and of their values and the title over them */
  row: GlassFont;
  boldRow: GlassFont;
}

/** A shape in white on a transparent canvas */
export interface GlassShape {
  canvas: HTMLCanvasElement;
  /** The pixels of the letters' size, which its relief depends on */
  em: number;
}

interface GlassGlyph {
  shape: GlassShape;
  /** The left bottom corner of the shape's quad and its size */
  rect: [number, number, number, number];
  opacity: number;
}

/**
 * A line of text around its middle: x from its left edge to its right one, y from its baseline to the top of its
 * capitals
 */
export interface GlassText {
  glyphs: GlassGlyph[];
  width: number;
  height: number;
}

interface TextPart {
  text: string;
  /** A share of the text's size */
  scale: number;
  opacity: number;
}

/** The letters of a page's large number, as large as those of the balance on the wallet's card */
export const NUMBER_SIZE = 56;
/** How opaque an amount's fraction and its currency are next to its whole part, as in that balance */
export const SECONDARY_OPACITY = 0.75;
/** Of the small title over a number, as opaque as the page's text under the number */
export const LABEL_OPACITY = 0.88;

/** Pixels that the letters of a number take in their pictures */
const NUMBER_EM = 256;
/** Pixels in a point of other texts, and the least and the most that their letters take */
const TEXT_PIXELS_PER_POINT = 4;
const LEAST_TEXT_EM = 96;
const MOST_TEXT_EM = 224;
const MOST_CANVAS_WIDTH = 2048;
/** Around a shape, in ems, for its soft shadow */
const MARGIN = 0.12;
/** How large an amount's fraction and its currency are next to its whole part */
const FRACTION_SCALE = 40 / 56;
const CURRENCY_SCALE = 48 / 56;
/** The letters of a small title over a page's number */
const LABEL_SIZE = 24;
const SIGNS = ['+', '-', '−'];
const DIGIT = /\p{N}/u;

/** Lays out text and keeps every shape it has drawn */
export class GlassTypesetter {
  private readonly shapes = new Map<string, GlassGlyph | undefined>();
  private readonly texts = new Map<string, GlassText>();
  private readonly widths = new Map<string, number>();
  private readonly metrics = new Map<string, { capHeight: number; digitWidth: number }>();
  private readonly context = document.createElement('canvas').getContext('2d')!;

  constructor(private readonly fonts: GlassFonts, readonly isRtl: boolean) {}

  /**
   * An amount as the app writes it, with a smaller and paler fraction and currency than its whole part, a sign that
   * joins it and digits of equal widths
   */
  setAmount(amount: string, size: number) {
    const letters = Array.from(amount);
    const first = letters.findIndex((letter) => DIGIT.test(letter));
    if (first < 0) return this.setNumber(amount, size);
    const end = letters.length - letters.slice().reverse().findIndex((letter) => DIGIT.test(letter));
    const point = letters.slice(first, end).lastIndexOf('.');
    const wholeEnd = point < 0 ? end : first + point;
    const start = letters.slice(0, first).join('');
    const isSigned = SIGNS.includes(start.trim());

    return this.setNumberParts([
      { text: isSigned ? '' : start, scale: CURRENCY_SCALE, opacity: SECONDARY_OPACITY },
      { text: (isSigned ? start.trim() : '') + letters.slice(first, wholeEnd).join(''), scale: 1, opacity: 1 },
      { text: letters.slice(wholeEnd, end).join(''), scale: FRACTION_SCALE, opacity: SECONDARY_OPACITY },
      { text: letters.slice(end).join(''), scale: CURRENCY_SCALE, opacity: SECONDARY_OPACITY },
    ], size);
  }

  /** Digits take equal widths, so a number that counts up keeps its place */
  setNumber(number: string, size: number) {
    return this.setNumberParts([{ text: number, scale: 1, opacity: 1 }], size);
  }

  /** A small title over a page's number, lighter than the number */
  setLabel(text: string) {
    return this.setText(text, this.fonts.label, LABEL_SIZE);
  }

  /** A text of a list's row */
  setRow(text: string, size: number, isBold = false) {
    return this.setText(text, isBold ? this.fonts.boldRow : this.fonts.row, size);
  }

  /** The lines of `text` as large as a page's number, or all smaller where one is wider than `width` */
  setLargeText(text: string, width: number) {
    const lines = text.split('\n').filter(Boolean);
    const full = lines.map((line) => this.setText(line, this.fonts.title, NUMBER_SIZE));
    const widest = Math.max(...full.map((line) => line.width));
    if (widest <= width) return full;

    return lines.map((line) => this.setText(line, this.fonts.title, NUMBER_SIZE * width / widest));
  }

  /** The shape of `image`, which is white, `size` points tall */
  setMark(image: CanvasImageSource & { width: number; height: number }, size: number): GlassText {
    const margin = Math.round(NUMBER_EM * MARGIN);
    const width = NUMBER_EM * image.width / image.height;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(width) + 2 * margin;
    canvas.height = NUMBER_EM + 2 * margin;
    canvas.getContext('2d')!.drawImage(image, margin, margin, width, NUMBER_EM);
    const scale = size / NUMBER_EM;
    const rect: GlassGlyph['rect'] = [
      -canvas.width * scale / 2, -canvas.height * scale / 2, canvas.width * scale, canvas.height * scale,
    ];

    return {
      glyphs: [{ shape: { canvas, em: NUMBER_EM }, rect, opacity: 1 }], width: width * scale, height: size,
    };
  }

  /** `parts` one after another, letter by letter, as most of them change while a number counts up */
  private setNumberParts(parts: TextPart[], size: number) {
    const font = this.fonts.number;
    const key = `number ${size} ${parts.map(({ text }) => text).join('|')}`;
    const known = this.texts.get(key);
    if (known) return known;

    const { capHeight, digitWidth } = this.getMetrics(font);
    const height = capHeight * size;
    const placed: { letter: string; x: number; scale: number; opacity: number }[] = [];
    let width = 0;
    for (const { text, scale, opacity } of parts) {
      let previous = '';
      for (const letter of text) {
        const own = this.measure(letter, font);
        const isDigit = DIGIT.test(letter);
        const advance = isDigit ? digitWidth : own;
        if (previous && !isDigit && !DIGIT.test(previous)) {
          width += (this.measure(previous + letter, font) - this.measure(previous, font) - own) * scale * size;
        }
        previous = letter;
        placed.push({ letter, x: width + (advance - own) / 2 * scale * size, scale, opacity });
        width += (advance + (font.letterSpacing ?? 0)) * scale * size;
      }
    }
    width -= (font.letterSpacing ?? 0) * size;
    const glyphs = placed.flatMap(({
      letter, x, scale, opacity,
    }) => {
      const glyph = this.getShape(letter, font, NUMBER_EM);
      if (!glyph) return [];

      return [{ ...glyph, opacity, rect: placeRect(glyph.rect, scale * size, x - width / 2, -height / 2) }];
    });
    const text = { glyphs, width, height };
    this.texts.set(key, text);

    return text;
  }

  /** The whole line is one shape, as letters of some scripts join and change places */
  private setText(text: string, font: GlassFont, size: number) {
    const key = `text ${font.weight} ${size} ${text}`;
    const known = this.texts.get(key);
    if (known) return known;

    const width = this.measure(text, font);
    const em = Math.min(
      Math.max(LEAST_TEXT_EM, Math.min(MOST_TEXT_EM, size * TEXT_PIXELS_PER_POINT)),
      MOST_CANVAS_WIDTH / (width + 2 * MARGIN),
    );
    const glyph = this.getShape(text, font, em);
    const height = this.getMetrics(font).capHeight * size;
    const line = {
      glyphs: glyph ? [{ ...glyph, rect: placeRect(glyph.rect, size, -width * size / 2, -height / 2) }] : [],
      width: width * size,
      height,
    };
    this.texts.set(key, line);

    return line;
  }

  /** The picture of `text` with a place for a size of 1, from the left end of its baseline */
  private getShape(text: string, font: GlassFont, em: number) {
    const key = `${font.family} ${font.weight} ${em} ${text}`;
    if (this.shapes.has(key)) return this.shapes.get(key);

    this.setFont(this.context, font, em);
    const {
      actualBoundingBoxLeft, actualBoundingBoxRight, actualBoundingBoxAscent, actualBoundingBoxDescent,
    } = this.context.measureText(text);
    const margin = em * MARGIN;
    const left = Math.floor(-actualBoundingBoxLeft - margin);
    const top = Math.floor(-actualBoundingBoxAscent - margin);
    const width = Math.ceil(actualBoundingBoxRight + margin) - left;
    const height = Math.ceil(actualBoundingBoxDescent + margin) - top;
    let glyph: GlassGlyph | undefined;
    if (actualBoundingBoxRight + actualBoundingBoxLeft > 0) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d')!;
      this.setFont(context, font, em);
      context.fillStyle = 'white';
      context.fillText(text, -left, -top);
      glyph = {
        shape: { canvas, em }, rect: [left / em, -(top + height) / em, width / em, height / em], opacity: 1,
      };
    }
    this.shapes.set(key, glyph);

    return glyph;
  }

  /** In ems */
  private measure(text: string, font: GlassFont) {
    const key = `${font.family} ${font.weight} ${text}`;
    let width = this.widths.get(key);
    if (width === undefined) {
      this.setFont(this.context, font, NUMBER_EM);
      width = this.context.measureText(text).width / NUMBER_EM;
      this.widths.set(key, width);
    }

    return width;
  }

  private getMetrics(font: GlassFont) {
    const key = `${font.family} ${font.weight}`;
    let metrics = this.metrics.get(key);
    if (!metrics) {
      this.setFont(this.context, font, NUMBER_EM);
      metrics = {
        capHeight: this.context.measureText('H').actualBoundingBoxAscent / NUMBER_EM,
        digitWidth: Math.max(...Array.from('0123456789', (digit) => this.measure(digit, font))),
      };
      this.metrics.set(key, metrics);
    }

    return metrics;
  }

  private setFont(context: CanvasRenderingContext2D, font: GlassFont, size: number) {
    context.font = `${font.weight} ${size}px ${font.family}`;
    // The letters of a number go left to right one by one, and `<` drawn alone right to left would turn into `>`
    context.direction = this.isRtl && font !== this.fonts.number ? 'rtl' : 'ltr';
    context.textAlign = 'left';
    context.textBaseline = 'alphabetic';
  }
}

function placeRect(
  [x, y, width, height]: GlassGlyph['rect'], size: number, left: number, bottom: number,
): GlassGlyph['rect'] {
  return [left + x * size, bottom + y * size, width * size, height * size];
}
