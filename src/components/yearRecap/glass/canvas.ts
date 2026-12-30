/** A canvas whose pixels are read back or handed to WebGL at once. One drawn on the GPU would hold up a frame. */
export function createReadableCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;

  return { canvas, context };
}
