import React, { useEffect, useRef, useState } from 'react';
import type {
  ActivePointer,
  BoardElement,
  InteractionMode,
  LineElement,
  Point,
  Tool,
} from '../types/whiteboard';
import type { OutgoingWhiteboardMessage } from './useWhiteboardConnection';

export interface CanvasTextInputPosition {
  x: number;
  y: number;
  worldX: number;
  worldY: number;
}

export interface ResetInteractionOptions {
  clearLineId?: boolean;
}

export interface UseWhiteboardInteractionOptions {
  canvasRef: React.RefObject<HTMLCanvasElement>;
  tool: Tool;
  color: string;
  width: number;
  role: 'editor' | 'viewer';
  canEdit: () => boolean;
  sendMessage: (payload: OutgoingWhiteboardMessage) => boolean;
  undoOwnerRef: React.MutableRefObject<string>;
  setElements: React.Dispatch<React.SetStateAction<BoardElement[]>>;
  panOffsetRef: React.MutableRefObject<Point>;
  setPanOffset: React.Dispatch<React.SetStateAction<Point>>;
  isTextInputOpen: boolean;
  onCanvasTextClick: (position: CanvasTextInputPosition) => void;
}

export const useWhiteboardInteraction = ({
  canvasRef,
  tool,
  color,
  width,
  role,
  canEdit,
  sendMessage,
  undoOwnerRef,
  setElements,
  panOffsetRef,
  setPanOffset,
  isTextInputOpen,
  onCanvasTextClick,
}: UseWhiteboardInteractionOptions) => {
  // 描画・パン用の内部状態
  const [isPanning, setIsPanning] = useState(false);
  const currentLineId = useRef<string | null>(null);
  const lastPos = useRef<Point>({ x: 0, y: 0 });
  const interactionModeRef = useRef<InteractionMode>('idle');
  const activePointersRef = useRef<ActivePointer[]>([]);
  const activePointerIdRef = useRef<number | null>(null);
  const endedPointerIdsRef = useRef(new Set<number>());
  const touchPanStartRef = useRef<Point>({ x: 0, y: 0 });
  const touchPanOffsetRef = useRef<Point>({ x: 0, y: 0 });
  const touchPanPointerIdsRef = useRef<[number, number] | null>(null);
  const panStartPointer = useRef<Point>({ x: 0, y: 0 });
  const currentUndoId = useRef<string | null>(null);
  const suppressNextCanvasClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);

  // RAF描画用Ref（Reactのレンダーサイクルを介さずキャンバスを直接更新）
  const currentStrokeRef = useRef<LineElement | null>(null);
  const currentStrokePointsRef = useRef<Point[]>([]);

  useEffect(() => () => {
    // アンマウント時はcaptureと操作状態を残さない。
    activePointersRef.current = [];
    endedPointerIdsRef.current.clear();
    activePointerIdRef.current = null;
    interactionModeRef.current = 'idle';
    touchPanPointerIdsRef.current = null;
    if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current);
    suppressNextCanvasClickRef.current = false;
    currentStrokeRef.current = null;
    currentStrokePointsRef.current = [];
  }, []);

  const resetInteraction = (options?: ResetInteractionOptions) => {
    currentStrokeRef.current = null;
    currentStrokePointsRef.current = [];
    if (options?.clearLineId) {
      currentLineId.current = null;
    }
    currentUndoId.current = null;
    activePointersRef.current = [];
    endedPointerIdsRef.current.clear();
    activePointerIdRef.current = null;
    interactionModeRef.current = 'idle';
    touchPanPointerIdsRef.current = null;
    if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current);
    suppressNextCanvasClickRef.current = false;
    setIsPanning(false);
  };

  // Pointer Eventsによるマウス・タッチ操作
  const setInteractionMode = (mode: InteractionMode) => {
    interactionModeRef.current = mode;
    setIsPanning(mode === 'mouse-panning' || mode === 'touch-panning');
  };

  const updatePanOffset = (next: Point) => {
    panOffsetRef.current = next;
    setPanOffset(next);
  };

  const updateActivePointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const next = {
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      clientX: e.clientX,
      clientY: e.clientY,
    };
    const index = activePointersRef.current.findIndex((pointer) => pointer.pointerId === e.pointerId);
    if (index === -1) {
      activePointersRef.current = [...activePointersRef.current, next];
    } else {
      const pointers = [...activePointersRef.current];
      pointers[index] = next;
      activePointersRef.current = pointers;
    }
  };

  const capturePointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // The pointer may already have left the document.
    }
  };

  const releasePointer = (pointerId: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    } catch {
      // Capture may already have been released by the browser.
    }
  };

  const getTouchPointers = () => activePointersRef.current.filter((pointer) => pointer.pointerType === 'touch');

  const suppressNextCanvasClick = () => {
    suppressNextCanvasClickRef.current = true;
    if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current);
    suppressClickTimerRef.current = window.setTimeout(() => {
      suppressNextCanvasClickRef.current = false;
      suppressClickTimerRef.current = null;
    }, 500);
  };

  const getTouchMidpoint = (pointers: ActivePointer[]): Point => {
    if (pointers.length < 2) return { x: 0, y: 0 };
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: (pointers[0].clientX + pointers[1].clientX) / 2 - rect.left,
      y: (pointers[0].clientY + pointers[1].clientY) / 2 - rect.top,
    };
  };

  const getTouchPanMidpoint = (): Point | null => {
    const ids = touchPanPointerIdsRef.current;
    if (!ids) return null;
    const pointers = ids.map((id) => activePointersRef.current.find((pointer) => pointer.pointerId === id));
    if (!pointers[0] || !pointers[1]) return null;
    return getTouchMidpoint([pointers[0], pointers[1]]);
  };

  // 座標計算ヘルパー
  const getClientCoordinates = (e: { clientX: number; clientY: number }) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();

    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const getWorldCoordinates = (e: { clientX: number; clientY: number }) => {
    const clientPos = getClientCoordinates(e);
    return {
      x: clientPos.x - panOffsetRef.current.x,
      y: clientPos.y - panOffsetRef.current.y,
    };
  };

  const commitCurrentStroke = () => {
    const stroke = currentStrokeRef.current;
    if (!stroke) return;
    if (canEdit()) {
      if (stroke.points.length === 1) {
        const point = stroke.points[0];
        sendMessage({
          type: 'draw_step',
          id: stroke.id,
          undoId: stroke.undoId,
          x0: point.x,
          y0: point.y,
          x1: point.x,
          y1: point.y,
          color: stroke.color,
          width: stroke.width,
        });
      }
      setElements((prev) => [...prev, stroke]);
    }
    currentStrokeRef.current = null;
    currentStrokePointsRef.current = [];
    currentLineId.current = null;
    currentUndoId.current = null;
  };

  const stopCurrentInteraction = () => {
    if (interactionModeRef.current === 'drawing') commitCurrentStroke();
    setInteractionMode('idle');
    activePointerIdRef.current = null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isTextInputOpen) return;
    endedPointerIdsRef.current.delete(e.pointerId);
    updateActivePointer(e);
    const touchPointers = getTouchPointers();

    // A blocked touch sequence must not be reinterpreted as a mouse/pen action.
    if (interactionModeRef.current === 'blocked') {
      capturePointer(e);
      return;
    }

    if (e.pointerType === 'touch') {
      if (touchPointers.length >= 3) {
        stopCurrentInteraction();
        setInteractionMode('blocked');
        suppressNextCanvasClick();
        capturePointer(e);
        return;
      }
      if (touchPointers.length === 2) {
        if (interactionModeRef.current === 'drawing') commitCurrentStroke();
        setInteractionMode('touch-panning');
        activePointerIdRef.current = null;
        touchPanPointerIdsRef.current = [touchPointers[0].pointerId, touchPointers[1].pointerId];
        touchPanStartRef.current = getTouchMidpoint(touchPointers);
        touchPanOffsetRef.current = { ...panOffsetRef.current };
        suppressNextCanvasClick();
        capturePointer(e);
        return;
      }
      if (tool === 'text' || !canEdit()) return;
    } else {
      const isPan = e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey);
      if (isPan) {
        e.preventDefault();
        setInteractionMode('mouse-panning');
        activePointerIdRef.current = e.pointerId;
        panStartPointer.current = getClientCoordinates(e);
        touchPanOffsetRef.current = { ...panOffsetRef.current };
        suppressNextCanvasClick();
        capturePointer(e);
        return;
      }
      if (e.button !== 0 || role === 'viewer' || tool === 'text' || !canEdit()) return;
    }

    if (role === 'viewer' || !canEdit()) return;
    setInteractionMode('drawing');
    activePointerIdRef.current = e.pointerId;
    capturePointer(e);
    const worldPos = getWorldCoordinates(e);
    lastPos.current = worldPos;
    const id = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const undoId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    currentLineId.current = id;
    currentUndoId.current = undoId;
    const strokeColor = tool === 'eraser' ? '#ffffff' : color;
    const strokeWidth = tool === 'eraser' ? width * 4 : width;
    currentStrokePointsRef.current = [worldPos];
    currentStrokeRef.current = {
      id,
      type: 'line',
      undoOwner: undoOwnerRef.current,
      undoId,
      points: [worldPos],
      color: strokeColor,
      width: strokeWidth,
    };
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (suppressNextCanvasClickRef.current) {
      suppressNextCanvasClickRef.current = false;
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      return;
    }
    if (tool !== 'text' || isTextInputOpen || role === 'viewer' || !canEdit()) return;
    const pos = getClientCoordinates(e);
    const worldPos = getWorldCoordinates(e);
    onCanvasTextClick({ x: pos.x, y: pos.y, worldX: worldPos.x, worldY: worldPos.y });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!activePointersRef.current.some((pointer) => pointer.pointerId === e.pointerId)) return;
    updateActivePointer(e);
    const touchPointers = getTouchPointers();
    if (interactionModeRef.current === 'blocked') return;

    if (interactionModeRef.current === 'touch-panning') {
      if (touchPointers.length !== 2) return;
      const mid = getTouchPanMidpoint();
      if (!mid) return;
      updatePanOffset({
        x: touchPanOffsetRef.current.x + mid.x - touchPanStartRef.current.x,
        y: touchPanOffsetRef.current.y + mid.y - touchPanStartRef.current.y,
      });
      return;
    }

    if (interactionModeRef.current === 'mouse-panning') {
      if (activePointerIdRef.current !== e.pointerId) return;
      const current = getClientCoordinates(e);
      updatePanOffset({
        x: touchPanOffsetRef.current.x + current.x - panStartPointer.current.x,
        y: touchPanOffsetRef.current.y + current.y - panStartPointer.current.y,
      });
      return;
    }

    if (interactionModeRef.current !== 'drawing' || activePointerIdRef.current !== e.pointerId) return;
    if (!canEdit()) {
      stopCurrentInteraction();
      return;
    }
    const worldPos = getWorldCoordinates(e);
    const lineId = currentLineId.current;
    if (!lineId) return;
    const strokeColor = tool === 'eraser' ? '#ffffff' : color;
    const strokeWidth = tool === 'eraser' ? width * 4 : width;
    const undoId = currentUndoId.current || lineId;
    const newPoints = [...currentStrokePointsRef.current, worldPos];
    currentStrokePointsRef.current = newPoints;
    currentStrokeRef.current = {
      id: lineId,
      type: 'line',
      undoOwner: undoOwnerRef.current,
      undoId,
      points: newPoints,
      color: strokeColor,
      width: strokeWidth,
    };
    if (canEdit()) {
      sendMessage({
        type: 'draw_step',
        id: lineId,
        undoId,
        x0: lastPos.current.x,
        y0: lastPos.current.y,
        x1: worldPos.x,
        y1: worldPos.y,
        color: strokeColor,
        width: strokeWidth,
      });
    }
    lastPos.current = worldPos;
  };

  const finishPointer = (pointerId: number) => {
    if (endedPointerIdsRef.current.has(pointerId)) return;
    endedPointerIdsRef.current.add(pointerId);
    const pointer = activePointersRef.current.find((item) => item.pointerId === pointerId);
    activePointersRef.current = activePointersRef.current.filter((item) => item.pointerId !== pointerId);
    releasePointer(pointerId);

    if (interactionModeRef.current === 'drawing' && activePointerIdRef.current === pointerId) {
      commitCurrentStroke();
      setInteractionMode('idle');
      activePointerIdRef.current = null;
    } else if (interactionModeRef.current === 'mouse-panning' && activePointerIdRef.current === pointerId) {
      setInteractionMode('idle');
      activePointerIdRef.current = null;
    } else if (interactionModeRef.current === 'touch-panning' || interactionModeRef.current === 'blocked') {
      if (getTouchPointers().length > 0 || pointer?.pointerType === 'touch') {
        setInteractionMode(getTouchPointers().length > 0 ? 'blocked' : 'idle');
      } else {
        setInteractionMode('idle');
      }
      if (getTouchPointers().length === 0) touchPanPointerIdsRef.current = null;
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => finishPointer(e.pointerId);
  const handlePointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => finishPointer(e.pointerId);
  const handleLostPointerCapture = (e: React.PointerEvent<HTMLCanvasElement>) => finishPointer(e.pointerId);

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    updatePanOffset({
      x: panOffsetRef.current.x - e.deltaX,
      y: panOffsetRef.current.y - e.deltaY,
    });
  };

  return {
    isPanning,
    currentStrokeRef,
    updatePanOffset,
    resetInteraction,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handlePointerCancel,
    handleLostPointerCapture,
    handleWheel,
    handleCanvasClick,
  };
};
