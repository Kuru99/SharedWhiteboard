import { describe, expect, it, vi } from 'vitest';
import type { BoardElement, LineElement, TextElement } from '../types/whiteboard';
import { drawElement, renderWhiteboardCanvas } from './canvasRenderer';

const createMockContext = () => {
  const ctx = {
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    closePath: vi.fn(),
    fillText: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    translate: vi.fn(),
    restore: vi.fn(),
    strokeStyle: '',
    lineWidth: 0,
    lineCap: '',
    lineJoin: '',
    fillStyle: '',
    font: '',
    textBaseline: '',
  };

  return ctx;
};

describe('drawElement', () => {
  it('線要素でbeginPath、moveTo、lineTo、strokeが呼ばれる', () => {
    const ctx = createMockContext();
    const line: LineElement = {
      id: 'line-1',
      type: 'line',
      undoOwner: 'user-a',
      undoId: 'undo-1',
      points: [
        { x: 1, y: 2 },
        { x: 10, y: 20 },
        { x: 30, y: 40 },
      ],
      color: '#eb4d4b',
      width: 4,
    };

    drawElement(ctx as unknown as CanvasRenderingContext2D, line);

    expect(ctx.beginPath).toHaveBeenCalledTimes(1);
    expect(ctx.moveTo).toHaveBeenCalledWith(1, 2);
    expect(ctx.lineTo).toHaveBeenNthCalledWith(1, 10, 20);
    expect(ctx.lineTo).toHaveBeenNthCalledWith(2, 30, 40);
    expect(ctx.stroke).toHaveBeenCalledTimes(1);
    expect(ctx.closePath).toHaveBeenCalledTimes(1);
  });

  it('線の色・太さが正しく設定される', () => {
    const ctx = createMockContext();
    const line: LineElement = {
      id: 'line-1',
      type: 'line',
      undoOwner: 'user-a',
      undoId: 'undo-1',
      points: [
        { x: 0, y: 0 },
        { x: 5, y: 5 },
      ],
      color: '#22a6b3',
      width: 7,
    };

    drawElement(ctx as unknown as CanvasRenderingContext2D, line);

    expect(ctx.strokeStyle).toBe('#22a6b3');
    expect(ctx.lineWidth).toBe(7);
  });

  it('テキスト要素でfillTextが正しい引数で呼ばれる', () => {
    const ctx = createMockContext();
    const text: TextElement = {
      id: 'text-1',
      type: 'text',
      undoOwner: 'user-a',
      undoId: 'undo-1',
      x: 100,
      y: 200,
      text: 'SharedWhiteboard',
      color: '#6ab04c',
      fontSize: 24,
    };

    drawElement(ctx as unknown as CanvasRenderingContext2D, text);

    expect(ctx.fillStyle).toBe('#6ab04c');
    expect(ctx.font).toBe('24px sans-serif');
    expect(ctx.textBaseline).toBe('top');
    expect(ctx.fillText).toHaveBeenCalledWith('SharedWhiteboard', 100, 200);
  });

  it('点が0個の線では描画処理が実行されない', () => {
    const ctx = createMockContext();
    const line: LineElement = {
      id: 'line-empty',
      type: 'line',
      undoOwner: 'user-a',
      undoId: 'undo-1',
      points: [],
      color: '#000000',
      width: 2,
    };

    drawElement(ctx as unknown as CanvasRenderingContext2D, line);

    expect(ctx.beginPath).not.toHaveBeenCalled();
    expect(ctx.moveTo).not.toHaveBeenCalled();
    expect(ctx.lineTo).not.toHaveBeenCalled();
    expect(ctx.stroke).not.toHaveBeenCalled();
  });
});

describe('renderWhiteboardCanvas', () => {
  const createMockCanvas = (ctx: ReturnType<typeof createMockContext> | null) => ({
    width: 800,
    height: 600,
    getContext: vi.fn().mockReturnValue(ctx),
  });

  const savedElements: BoardElement[] = [
    {
      id: 'line-1',
      type: 'line',
      undoOwner: 'user-a',
      undoId: 'undo-1',
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
      ],
      color: '#000000',
      width: 2,
    },
    {
      id: 'text-1',
      type: 'text',
      undoOwner: 'user-a',
      undoId: 'undo-2',
      x: 50,
      y: 60,
      text: 'Saved',
      color: '#eb4d4b',
      fontSize: 18,
    },
  ];

  const currentStroke: LineElement = {
    id: 'stroke-1',
    type: 'line',
    undoOwner: 'user-a',
    undoId: 'undo-3',
    points: [
      { x: 20, y: 20 },
      { x: 40, y: 50 },
    ],
    color: '#be2edd',
    width: 5,
  };

  it('Canvasが正しくクリアされ、panOffsetに応じてtranslateが呼ばれる', () => {
    const ctx = createMockContext();
    const canvas = createMockCanvas(ctx);

    renderWhiteboardCanvas(canvas as unknown as HTMLCanvasElement, [], null, { x: 120, y: -40 });

    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 800, 600);
    expect(ctx.save).toHaveBeenCalledTimes(1);
    expect(ctx.translate).toHaveBeenCalledWith(120, -40);
    expect(ctx.restore).toHaveBeenCalledTimes(1);
  });

  it('保存済み要素と描画中のストロークが描画される', () => {
    const ctx = createMockContext();
    const canvas = createMockCanvas(ctx);

    renderWhiteboardCanvas(
      canvas as unknown as HTMLCanvasElement,
      savedElements,
      currentStroke,
      { x: 0, y: 0 }
    );

    expect(ctx.stroke).toHaveBeenCalledTimes(2);
    expect(ctx.fillText).toHaveBeenCalledWith('Saved', 50, 60);
    expect(ctx.moveTo).toHaveBeenNthCalledWith(1, 0, 0);
    expect(ctx.moveTo).toHaveBeenNthCalledWith(2, 20, 20);
  });

  it('currentStrokeがnullでも正常に動作する', () => {
    const ctx = createMockContext();
    const canvas = createMockCanvas(ctx);

    renderWhiteboardCanvas(canvas as unknown as HTMLCanvasElement, savedElements, null, { x: 10, y: 20 });

    expect(ctx.stroke).toHaveBeenCalledTimes(1);
    expect(ctx.fillText).toHaveBeenCalledWith('Saved', 50, 60);
    expect(ctx.restore).toHaveBeenCalledTimes(1);
  });

  it('getContextがnullの場合に安全に終了する', () => {
    const canvas = createMockCanvas(null);

    expect(() =>
      renderWhiteboardCanvas(canvas as unknown as HTMLCanvasElement, savedElements, currentStroke, { x: 0, y: 0 })
    ).not.toThrow();
    expect(canvas.getContext).toHaveBeenCalledWith('2d');
  });
});
