export interface TicketMatrix {
  size: number;
  data: number[];
}

export function qrLayout(matrix: TicketMatrix, maxPixels: number) {
  const modules = matrix.size + 8;
  const scale = Math.max(1, Math.floor(maxPixels / modules));
  return { scale, pixels: modules * scale };
}

export function drawTicketQr(context: WechatMiniprogram.CanvasContext, matrix: TicketMatrix, scale: number) {
  const pixels = (matrix.size + 8) * scale;
  context.setFillStyle('#ffffff');
  context.fillRect(0, 0, pixels, pixels);
  context.setFillStyle('#000000');
  matrix.data.forEach((dark, i) => {
    if (dark) {
      const column = i % matrix.size;
      const row = Math.floor(i / matrix.size);
      context.fillRect((column + 4) * scale, (row + 4) * scale, scale, scale);
    }
  });
  context.draw();
}
