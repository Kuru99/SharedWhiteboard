import type { BoardElement, LineElement } from '../types/whiteboard';

export interface IncomingDrawStepData {
  id: string;
  undoOwner: string;
  undoId?: unknown;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  color: string;
  width: number;
}

export interface IncomingTextData {
  id: string;
  undoOwner: string;
  undoId?: unknown;
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
}

export const applyIncomingDrawStep = (
  prev: BoardElement[],
  data: IncomingDrawStepData
): BoardElement[] => {
  const { id, undoOwner, x0, y0, x1, y1, color: strokeColor, width: strokeWidth } = data;
  const undoId = typeof data.undoId === 'string' && data.undoId ? data.undoId : id;
  const index = prev.findIndex((el) => el.id === id && el.undoOwner === undoOwner && el.undoId === undoId);
  if (index !== -1) {
    const line = prev[index] as LineElement;
    const lastPoint = line.points[line.points.length - 1];

    // 履歴内で同じ線の連続セグメントだけをつなぎ、重複したセグメントは無視する
    if (lastPoint && lastPoint.x === x0 && lastPoint.y === y0) {
      const updated = { ...line };
      updated.points = [...line.points, { x: x1, y: y1 }];
      const next = [...prev];
      next[index] = updated;
      return next;
    }
    return prev;
  } else {
    return [
      ...prev,
      {
        id,
        type: 'line',
        undoOwner,
        undoId,
        points: [
          { x: x0, y: y0 },
          { x: x1, y: y1 },
        ],
        color: strokeColor,
        width: strokeWidth,
      },
    ];
  }
};

export const applyIncomingText = (
  prev: BoardElement[],
  data: IncomingTextData
): BoardElement[] => {
  const { id, undoOwner, x, y, text, color: textColor, fontSize } = data;
  const undoId = typeof data.undoId === 'string' && data.undoId ? data.undoId : id;
  if (prev.some((el) => el.id === id && el.undoOwner === undoOwner && el.undoId === undoId)) return prev;
  return [
    ...prev,
    { id, type: 'text', undoOwner, undoId, x, y, text, color: textColor, fontSize },
  ];
};

export const applyIncomingUndo = (
  prev: BoardElement[],
  id: string,
  undoOwner: string,
  undoId: string
): BoardElement[] => {
  const targetUndoId = undoId || id;
  return prev.filter((el) => (
    el.id !== id || el.undoOwner !== undoOwner || el.undoId !== targetUndoId
  ));
};
