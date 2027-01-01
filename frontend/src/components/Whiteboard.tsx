import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  type BoardElement,
  type Tool,
  type WhiteboardProps,
  connectionStatusLabels,
} from '../types/whiteboard';
import {
  applyIncomingDrawStep,
  applyIncomingText,
  applyIncomingUndo,
} from '../utils/whiteboardElements';
import { useWhiteboardConnection } from '../hooks/useWhiteboardConnection';
import { useWhiteboardToolbar } from '../hooks/useWhiteboardToolbar';
import {
  type ResetInteractionOptions,
  useWhiteboardInteraction,
} from '../hooks/useWhiteboardInteraction';
import { useWhiteboardRendering } from '../hooks/useWhiteboardRendering';
import { useWhiteboardTextInput } from '../hooks/useWhiteboardTextInput';
import { useWhiteboardKeyboardShortcuts } from '../hooks/useWhiteboardKeyboardShortcuts';
import { useWhiteboardPersistence } from '../hooks/useWhiteboardPersistence';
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

  // RAF描画・インタラクション間で共有するRef
  const elementsRef = useRef<BoardElement[]>([]);
  const panOffsetRef = useRef({ x: 0, y: 0 });

  // 接続フックのコールバックから最新のリセット処理を呼ぶためのRef
  const resetInteractionRef = useRef<(options?: ResetInteractionOptions) => void>(() => {});
  const resetTextInputRef = useRef<() => void>(() => {});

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
      resetTextInputRef.current();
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

  // テキスト入力オーバーレイ
  const {
    inputRef,
    textInput,
    textValue,
    setTextValue,
    openTextInput,
    cancelTextInput,
    resetTextInput,
    submitText,
  } = useWhiteboardTextInput({
    color,
    width,
    canEdit,
    sendMessage,
    undoOwnerRef,
    setElements,
  });
  resetTextInputRef.current = resetTextInput;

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
    onCanvasTextClick: openTextInput,
  });
  resetInteractionRef.current = resetInteraction;

  // パレット（ツールバー）制御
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

  // Canvasリサイズ監視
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

  // アクションツールバー処理
  const handleUndo = useCallback(() => {
    if (canEdit()) {
      sendMessage({ type: 'undo' });
    }
  }, [canEdit, sendMessage]);

  const handleClear = () => {
    if (!canEdit()) return;
    if (window.confirm("本当にキャンバス全体を消去しますか？")) {
      if (!canEdit()) return;
      if (!sendMessage({ type: 'clear' })) return;
      setElements([]);
    }
  };

  // グローバルキーボードショートカット
  useWhiteboardKeyboardShortcuts({
    boardId,
    onUndo: handleUndo,
    onSelectTool: setTool,
    setColor,
    setWidth,
  });

  // Ref同期とRAF描画ループ
  useWhiteboardRendering({
    canvasRef,
    elements,
    elementsRef,
    panOffset,
    panOffsetRef,
    currentStrokeRef,
  });

  // localStorage自動保存
  useWhiteboardPersistence({
    boardId,
    connectionStatus,
    elements,
    canEdit,
  });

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
          onCancel={cancelTextInput}
        />
      )}
    </div>
  );
};

export default Whiteboard;
