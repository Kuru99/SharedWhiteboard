import React, { useRef, useEffect, useState } from 'react';
import {
  type TextElement,
  type BoardElement,
  type Tool,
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
import {
  type CanvasTextInputPosition,
  type ResetInteractionOptions,
  useWhiteboardInteraction,
} from '../hooks/useWhiteboardInteraction';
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

  // RAF描画用Ref（Reactのレンダーサイクルを介さずキャンバスを直接更新）
  const elementsRef = useRef<BoardElement[]>([]);
  const panOffsetRef = useRef({ x: 0, y: 0 });
  const rafRef = useRef<number | null>(null);

  // 接続フックのコールバックから最新のインタラクションリセット処理を呼ぶためのRef
  const resetInteractionRef = useRef<(options?: ResetInteractionOptions) => void>(() => {});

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
      resetInteractionRef.current();
    },
    onConnectionOpen: () => {
      setElements([]);
      elementsRef.current = [];
    },
    onDisconnect: () => {
      resetInteractionRef.current({ clearLineId: true });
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

  // テキスト入力オーバーレイ用の状態
  const inputRef = useRef<HTMLInputElement>(null);
  const [textInput, setTextInput] = useState<CanvasTextInputPosition | null>(null);
  const [textValue, setTextValue] = useState('');

  // Canvas操作（描画・パン・Pointer Events・座標変換・Canvasクリック）
  const {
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
  } = useWhiteboardInteraction({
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
    isTextInputOpen: textInput !== null,
    onCanvasTextClick: (position) => {
      setTextInput(position);
      setTextValue('');
    },
  });
  resetInteractionRef.current = resetInteraction;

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
