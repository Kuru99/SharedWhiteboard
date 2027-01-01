import React, { useRef, useEffect, useState } from 'react';
import {
  type Point,
  type LineElement,
  type TextElement,
  type BoardElement,
  type Tool,
  type InteractionMode,
  type ActivePointer,
  type WhiteboardProps,
  colors,
  connectionStatusLabels,
} from '../types/whiteboard';
import { renderWhiteboardCanvas } from '../utils/canvasRenderer';
import {
  applyIncomingDrawStep,
  applyIncomingText,
  applyIncomingUndo,
} from '../utils/whiteboardElements';
import { useWhiteboardConnection } from '../hooks/useWhiteboardConnection';
import { useWhiteboardToolbar } from '../hooks/useWhiteboardToolbar';
import WhiteboardToolbar from './WhiteboardToolbar';
import WhiteboardCanvas from './WhiteboardCanvas';
import WhiteboardTextInput from './WhiteboardTextInput';
import './Whiteboard.css';

const Whiteboard: React.FC<WhiteboardProps> = ({ boardId, guestId, accessToken = '', onRoleUpdate }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // ホワイトボードの状態
  const [elements, setElements] = useState<BoardElement[]>([]);
  const [tool, setTool] = useState<Tool>('pencil');
  const [color, setColor] = useState('#000000');
  const [width, setWidth] = useState(3);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });

  const {
    role,
    connectionStatus,
    undoOwnerRef,
    canEdit,
    sendMessage,
  } = useWhiteboardConnection({
    boardId,
    guestId,
    accessToken,
    elements,
    onRoleUpdate,
    onResetBoardState: () => {
      setElements([]);
      elementsRef.current = [];
      currentStrokeRef.current = null;
      currentStrokePointsRef.current = [];
      currentUndoId.current = null;
      activePointersRef.current = [];
      endedPointerIdsRef.current.clear();
      activePointerIdRef.current = null;
      interactionModeRef.current = 'idle';
      touchPanPointerIdsRef.current = null;
      if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current);
      suppressNextCanvasClickRef.current = false;
      setIsPanning(false);
    },
    onConnectionOpen: () => {
      setElements([]);
      elementsRef.current = [];
    },
    onDisconnect: () => {
      currentStrokeRef.current = null;
      currentStrokePointsRef.current = [];
      currentLineId.current = null;
      currentUndoId.current = null;
      setIsPanning(false);
      activePointersRef.current = [];
      endedPointerIdsRef.current.clear();
      activePointerIdRef.current = null;
      interactionModeRef.current = 'idle';
      touchPanPointerIdsRef.current = null;
      if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current);
      suppressNextCanvasClickRef.current = false;
      setTextInput(null);
      setTextValue('');
    },
    onDrawStep: (data) => {
      setElements((prev) => applyIncomingDrawStep(prev, data));
    },
    onText: (data) => {
      setElements((prev) => applyIncomingText(prev, data));
    },
    onUndo: (id, undoOwner, undoId) => {
      setElements((prev) => applyIncomingUndo(prev, id, undoOwner, undoId));
    },
    onClear: () => {
      setElements([]);
    },
  });

  // 描画・パン用の内部状態
  const [isPanning, setIsPanning] = useState(false);
  const currentLineId = useRef<string | null>(null);
  const lastPos = useRef<Point>({ x: 0, y: 0 });
  const interactionModeRef = useRef<InteractionMode>('idle');
  const activePointersRef = useRef<ActivePointer[]>([]);
  const activePointerIdRef = useRef<number | null>(null);
  const endedPointerIdsRef = useRef(new Set<number>());
  const touchPanStartRef = useRef<Point>({ x: 0, y: 0 });
  const touchPanOffsetRef = useRef({ x: 0, y: 0 });
  const touchPanPointerIdsRef = useRef<[number, number] | null>(null);
  const panStartPointer = useRef<Point>({ x: 0, y: 0 });
  const currentUndoId = useRef<string | null>(null);
  const suppressNextCanvasClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);

  // RAF描画用Ref（Reactのレンダーサイクルを介さずキャンバスを直接更新）
  const elementsRef = useRef<BoardElement[]>([]);
  const currentStrokeRef = useRef<LineElement | null>(null);
  const currentStrokePointsRef = useRef<Point[]>([]);
  const panOffsetRef = useRef({ x: 0, y: 0 });
  const rafRef = useRef<number | null>(null);

  // テキスト入力オーバーレイ用の状態
  const inputRef = useRef<HTMLInputElement>(null);
  const [textInput, setTextInput] = useState<{
    x: number;
    y: number;
    worldX: number;
    worldY: number;
  } | null>(null);
  const [textValue, setTextValue] = useState('');

  // テキスト入力表示時、確実にフォーカスを当てる
  useEffect(() => {
    if (textInput && inputRef.current) {
      // 少し遅延を入れてレンダリング完了後にフォーカスさせる
      const timer = setTimeout(() => {
        inputRef.current?.focus();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [textInput]);

  // パレット（ツールバー）制御: 表示 / 位置 / サイズ / 移動モード / ドラッグ / 永続化
  const {
    toolbarRef,
    settingsPanelRef,
    paletteVisible,
    palettePos,
    paletteScale,
    isMobileToolbar,
    mobilePaletteOffset,
    isMovingMode,
    settingsOpen,
    showPalette,
    hidePalette,
    toggleMovingMode,
    toggleSettings,
    decreaseScale,
    increaseScale,
    handleToolbarPointerDown,
  } = useWhiteboardToolbar(tool);



  // 1. Canvasリサイズ監視とグローバルキーボードショートカット
  useEffect(() => {
    const resizeCanvas = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const parent = canvas.parentElement;
        if (parent) {
          const width = parent.clientWidth;
          const height = parent.clientHeight;
          if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
          }
        }
      }
    };
    const canvasParent = canvasRef.current?.parentElement ?? null;
    const resizeObserver = canvasParent && typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(resizeCanvas)
      : null;
    if (canvasParent && resizeObserver) resizeObserver.observe(canvasParent);

    window.addEventListener('resize', resizeCanvas);
    resizeCanvas();

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', resizeCanvas);
    };
  }, [boardId]);

  useEffect(() => {
    // グローバルキーボードショートカット
    const handleKeyDown = (e: KeyboardEvent) => {
      // 入力フィールドフォーカス中はショートカットを無視
      if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'TEXTAREA') {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      } else if (e.key === 'Escape') {
        setTool('pencil');
      } else if (e.key.toLowerCase() === 'p') {
        setTool('pencil');
      } else if (e.key.toLowerCase() === 'e') {
        setTool('eraser');
      } else if (e.key.toLowerCase() === 't') {
        setTool('text');
      } else if (e.key === '[') {
        setWidth((w) => Math.max(2, w - 1));
      } else if (e.key === ']') {
        setWidth((w) => Math.min(15, w + 1));
      } else if (['1', '2', '3', '4', '5', '6'].includes(e.key)) {
        const index = parseInt(e.key) - 1;
        if (index < colors.length) {
          setColor(colors[index]);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [boardId, canEdit, sendMessage]);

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

  // 2a. Refをstateと同期（RAFループから参照するため）
  useEffect(() => { elementsRef.current = elements; }, [elements]);
  useEffect(() => { panOffsetRef.current = panOffset; }, [panOffset]);

  // 2b. RAFレンダーループ（Reactのレンダーサイクルと独立して60fps描画）
  useEffect(() => {
    const render = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        renderWhiteboardCanvas(
          canvas,
          elementsRef.current,
          currentStrokeRef.current,
          panOffsetRef.current
        );
      }
      rafRef.current = requestAnimationFrame(render);
    };

    rafRef.current = requestAnimationFrame(render);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []); // マウント時に一度だけ起動

  // 4. Pointer Eventsによるマウス・タッチ操作
  const setInteractionMode = (mode: InteractionMode) => {
    interactionModeRef.current = mode;
    setIsPanning(mode === 'mouse-panning' || mode === 'touch-panning');
  };

  const updatePanOffset = (next: { x: number; y: number }) => {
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
    if (textInput) return;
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
    if (tool !== 'text' || textInput || role === 'viewer' || !canEdit()) return;
    const pos = getClientCoordinates(e);
    const worldPos = getWorldCoordinates(e);
    setTextInput({ x: pos.x, y: pos.y, worldX: worldPos.x, worldY: worldPos.y });
    setTextValue('');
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

  // 5. 座標計算ヘルパー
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

  // 6. テキスト送信処理
  const submitText = () => {
    if (!textInput) return;
    if (!canEdit()) {
      setTextInput(null);
      setTextValue('');
      return;
    }

    if (textValue.trim() !== '') {
      const textId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      const undoId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      const fontSize = width * 5; // 太さスライダーを文字サイズに流用

      const newText: TextElement = {
        id: textId,
        type: 'text',
        undoOwner: undoOwnerRef.current,
        undoId,
        x: textInput.worldX,
        y: textInput.worldY,
        text: textValue,
        color: color,
        fontSize: fontSize,
      };

      if (
        sendMessage({
          type: 'text',
          id: textId,
          undoId,
          x: textInput.worldX,
          y: textInput.worldY,
          text: textValue,
          color: color,
          fontSize: fontSize,
        })
      ) {
        setElements((prev) => [...prev, newText]);
      }
    }

    setTextInput(null);
    setTextValue('');
  };

  // 7. アクションツールバー処理
  const handleUndo = () => {
    if (canEdit()) {
      sendMessage({ type: 'undo' });
    }
  };

  const handleClear = () => {
    if (!canEdit()) return;
    if (window.confirm("本当にキャンバス全体を消去しますか？")) {
      if (!canEdit()) return;
      if (!sendMessage({ type: 'clear' })) return;
      setElements([]);
    }
  };

  const saveBoardToLocalStorage = (boardElements: BoardElement[]) => {
    try {
      const boardData = {
        boardId,
        timestamp: new Date().toISOString(),
        elements: boardElements,
      };
      localStorage.setItem(`board-${boardId}`, JSON.stringify(boardData));
    } catch (error) {
      console.error('Auto-save error:', error);
    }
  };

  useEffect(() => {
    if (connectionStatus === 'connected' && canEdit()) {
      saveBoardToLocalStorage(elements);
    }
  }, [boardId, connectionStatus, elements]);

  return (
    <div className="whiteboard-wrapper">
      <div
        className={`connection-status ${connectionStatus}`}
        data-connection-state={connectionStatus}
        role="status"
        aria-live="polite"
      >
        {connectionStatusLabels[connectionStatus]}
      </div>
      {role !== 'viewer' && (
        <WhiteboardToolbar
          toolbarRef={toolbarRef}
          settingsPanelRef={settingsPanelRef}
          paletteVisible={paletteVisible}
          palettePos={palettePos}
          paletteScale={paletteScale}
          isMobileToolbar={isMobileToolbar}
          mobilePaletteOffset={mobilePaletteOffset}
          isMovingMode={isMovingMode}
          settingsOpen={settingsOpen}
          tool={tool}
          color={color}
          width={width}
          canEdit={canEdit()}
          onShowPalette={showPalette}
          onHidePalette={hidePalette}
          onPointerDown={handleToolbarPointerDown}
          onToggleMovingMode={toggleMovingMode}
          onSelectTool={setTool}
          onToggleSettings={toggleSettings}
          onUndo={handleUndo}
          onClear={handleClear}
          onSelectColor={setColor}
          onChangeWidth={setWidth}
          onDecreaseScale={decreaseScale}
          onIncreaseScale={increaseScale}
          onResetPan={() => updatePanOffset({ x: 0, y: 0 })}
        />
      )}

      {/* キャンバス */}
      <WhiteboardCanvas
        canvasRef={canvasRef}
        cursor={tool === 'text' ? 'text' : isPanning ? 'grabbing' : 'crosshair'}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handleLostPointerCapture}
        onWheel={handleWheel}
        onClick={handleCanvasClick}
      />

      {/* テキスト入力用オーバーレイ */}
      {textInput && (
        <WhiteboardTextInput
          inputRef={inputRef}
          x={textInput.x}
          y={textInput.y}
          value={textValue}
          color={color}
          fontSize={width * 5}
          onChange={setTextValue}
          onSubmit={submitText}
          onCancel={() => setTextInput(null)}
        />
      )}

    </div>
  );
};

export default Whiteboard;
