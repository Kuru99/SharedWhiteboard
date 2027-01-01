import { describe, expect, it } from 'vitest';
import type { BoardElement } from '../types/whiteboard';
import {
  applyIncomingDrawStep,
  applyIncomingText,
  applyIncomingUndo,
} from './whiteboardElements';

describe('applyIncomingDrawStep', () => {
  it('新しい描画要素が正しく追加される', () => {
    const result = applyIncomingDrawStep([], {
      id: 'line-1',
      undoOwner: 'user-a',
      undoId: 'undo-1',
      x0: 10,
      y0: 20,
      x1: 30,
      y1: 40,
      color: '#000000',
      width: 3,
    });

    expect(result).toEqual([
      {
        id: 'line-1',
        type: 'line',
        undoOwner: 'user-a',
        undoId: 'undo-1',
        points: [
          { x: 10, y: 20 },
          { x: 30, y: 40 },
        ],
        color: '#000000',
        width: 3,
      },
    ]);
  });

  it('同じ描画操作の連続した座標が追加される', () => {
    const initial = applyIncomingDrawStep([], {
      id: 'line-1',
      undoOwner: 'user-a',
      undoId: 'undo-1',
      x0: 0,
      y0: 0,
      x1: 10,
      y1: 20,
      color: '#eb4d4b',
      width: 2,
    });

    const result = applyIncomingDrawStep(initial, {
      id: 'line-1',
      undoOwner: 'user-a',
      undoId: 'undo-1',
      x0: 10,
      y0: 20,
      x1: 25,
      y1: 35,
      color: '#eb4d4b',
      width: 2,
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: 'line-1',
      type: 'line',
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 20 },
        { x: 25, y: 35 },
      ],
    });
  });

  it('座標が連続しない場合は追加されない', () => {
    const initial = applyIncomingDrawStep([], {
      id: 'line-1',
      undoOwner: 'user-a',
      undoId: 'undo-1',
      x0: 0,
      y0: 0,
      x1: 10,
      y1: 20,
      color: '#000000',
      width: 2,
    });

    const result = applyIncomingDrawStep(initial, {
      id: 'line-1',
      undoOwner: 'user-a',
      undoId: 'undo-1',
      x0: 15,
      y0: 25,
      x1: 30,
      y1: 40,
      color: '#000000',
      width: 2,
    });

    expect(result).toBe(initial);
  });

  it('undoIdがない場合はidが代用される', () => {
    const result = applyIncomingDrawStep([], {
      id: 'line-fallback',
      undoOwner: 'user-a',
      x0: 1,
      y0: 2,
      x1: 3,
      y1: 4,
      color: '#000000',
      width: 1,
    });

    expect(result).toHaveLength(1);
    expect(result[0].undoId).toBe('line-fallback');
  });

  it('別のundoOwnerやundoIdの描画操作が混同されない', () => {
    const step1 = applyIncomingDrawStep([], {
      id: 'line-1',
      undoOwner: 'user-a',
      undoId: 'undo-1',
      x0: 0,
      y0: 0,
      x1: 10,
      y1: 10,
      color: '#000000',
      width: 2,
    });

    const step2 = applyIncomingDrawStep(step1, {
      id: 'line-1',
      undoOwner: 'user-b',
      undoId: 'undo-1',
      x0: 10,
      y0: 10,
      x1: 20,
      y1: 20,
      color: '#eb4d4b',
      width: 4,
    });

    const step3 = applyIncomingDrawStep(step2, {
      id: 'line-1',
      undoOwner: 'user-a',
      undoId: 'undo-2',
      x0: 10,
      y0: 10,
      x1: 30,
      y1: 30,
      color: '#6ab04c',
      width: 6,
    });

    expect(step3).toHaveLength(3);
    expect(step3[0]).toMatchObject({ undoOwner: 'user-a', undoId: 'undo-1', points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] });
    expect(step3[1]).toMatchObject({ undoOwner: 'user-b', undoId: 'undo-1', points: [{ x: 10, y: 10 }, { x: 20, y: 20 }] });
    expect(step3[2]).toMatchObject({ undoOwner: 'user-a', undoId: 'undo-2', points: [{ x: 10, y: 10 }, { x: 30, y: 30 }] });
  });
});

describe('applyIncomingText', () => {
  it('テキスト要素が正しく追加される', () => {
    const result = applyIncomingText([], {
      id: 'text-1',
      undoOwner: 'user-a',
      undoId: 'undo-1',
      x: 50,
      y: 60,
      text: 'Hello',
      color: '#22a6b3',
      fontSize: 20,
    });

    expect(result).toEqual([
      {
        id: 'text-1',
        type: 'text',
        undoOwner: 'user-a',
        undoId: 'undo-1',
        x: 50,
        y: 60,
        text: 'Hello',
        color: '#22a6b3',
        fontSize: 20,
      },
    ]);
  });

  it('同じ操作が重複して追加されない', () => {
    const initial = applyIncomingText([], {
      id: 'text-1',
      undoOwner: 'user-a',
      undoId: 'undo-1',
      x: 50,
      y: 60,
      text: 'Hello',
      color: '#22a6b3',
      fontSize: 20,
    });

    const result = applyIncomingText(initial, {
      id: 'text-1',
      undoOwner: 'user-a',
      undoId: 'undo-1',
      x: 100,
      y: 120,
      text: 'Duplicate',
      color: '#000000',
      fontSize: 16,
    });

    expect(result).toBe(initial);
  });

  it('undoIdがない場合はidが代用される', () => {
    const result = applyIncomingText([], {
      id: 'text-fallback',
      undoOwner: 'user-a',
      x: 10,
      y: 20,
      text: 'Fallback',
      color: '#000000',
      fontSize: 16,
    });

    expect(result).toHaveLength(1);
    expect(result[0].undoId).toBe('text-fallback');
  });
});

describe('applyIncomingUndo', () => {
  const baseElements: BoardElement[] = [
    {
      id: 'el-1',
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
      id: 'el-1',
      type: 'line',
      undoOwner: 'user-b',
      undoId: 'undo-1',
      points: [
        { x: 5, y: 5 },
        { x: 15, y: 15 },
      ],
      color: '#eb4d4b',
      width: 2,
    },
    {
      id: 'el-1',
      type: 'text',
      undoOwner: 'user-a',
      undoId: 'undo-2',
      x: 20,
      y: 30,
      text: 'Keep',
      color: '#000000',
      fontSize: 16,
    },
  ];

  it('指定した描画要素が削除される', () => {
    const result = applyIncomingUndo(baseElements, 'el-1', 'user-a', 'undo-1');

    expect(result).toHaveLength(2);
    expect(result).toEqual([baseElements[1], baseElements[2]]);
  });

  it('別ユーザーの要素は削除されない', () => {
    const result = applyIncomingUndo(baseElements, 'el-1', 'user-c', 'undo-1');

    expect(result).toEqual(baseElements);
  });

  it('別のundoIdの要素は削除されない', () => {
    const result = applyIncomingUndo(baseElements, 'el-1', 'user-a', 'undo-999');

    expect(result).toEqual(baseElements);
  });

  it('対象が存在しない場合も安全に処理される', () => {
    const result = applyIncomingUndo(baseElements, 'missing-id', 'user-a', 'undo-1');

    expect(result).toEqual(baseElements);
  });
});
