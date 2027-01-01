import type { BoardElement, LineElement, Point, TextElement } from '../types/whiteboard';

export const drawElement = (ctx: CanvasRenderingContext2D, el: BoardElement): void => {
  if (el.type === 'line') {
    const line = el as LineElement;
    if (line.points.length < 1) return;
    ctx.beginPath();
    ctx.moveTo(line.points[0].x, line.points[0].y);
    for (let i = 1; i < line.points.length; i++) {
      ctx.lineTo(line.points[i].x, line.points[i].y);
    }
    ctx.strokeStyle = line.color;
    ctx.lineWidth = line.width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.closePath();
  } else if (el.type === 'text') {
    const txt = el as TextElement;
    ctx.fillStyle = txt.color;
    ctx.font = `${txt.fontSize}px sans-serif`;
    ctx.textBaseline = 'top';
    ctx.fillText(txt.text, txt.x, txt.y);
  }
};

export const renderWhiteboardCanvas = (
  canvas: HTMLCanvasElement,
  elements: BoardElement[],
  currentStroke: LineElement | null,
  panOffset: Point
): void => {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(panOffset.x, panOffset.y);
  // コミット済み要素を描画
  elements.forEach((el) => drawElement(ctx, el));
  // 描画中のストローク（stateに未コミット）を最前面に描画
  if (currentStroke) {
    drawElement(ctx, currentStroke);
  }
  ctx.restore();
};
