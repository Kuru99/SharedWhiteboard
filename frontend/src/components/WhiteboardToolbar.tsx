import React, { useEffect, useRef, useState } from 'react';
import { type Point, type Tool, colors } from '../types/whiteboard';
import {
  ClearIcon,
  CloseIcon,
  EraserIcon,
  LockIcon,
  PencilIcon,
  ResetPanIcon,
  SettingsIcon,
  TextIcon,
  UndoIcon,
  UnlockIcon,
} from './ui';

interface WhiteboardToolbarProps {
  toolbarRef: React.RefObject<HTMLDivElement>;
  settingsPanelRef: React.RefObject<HTMLDivElement>;
  paletteVisible: boolean;
  palettePos: { bottom: number; left: number | null };
  paletteScale: number;
  isMobileToolbar: boolean;
  mobilePaletteOffset: Point;
  isMovingMode: boolean;
  settingsOpen: boolean;
  tool: Tool;
  color: string;
  width: number;
  canEdit: boolean;
  onShowPalette: () => void;
  onHidePalette: () => void;
  onPointerDown: React.PointerEventHandler<HTMLDivElement>;
  onToggleMovingMode: () => void;
  onSelectTool: (tool: Tool) => void;
  onToggleSettings: () => void;
  onUndo: () => void;
  onClear: () => void;
  onSelectColor: (color: string) => void;
  onChangeWidth: (width: number) => void;
  onDecreaseScale: () => void;
  onIncreaseScale: () => void;
  onResetPan: () => void;
}

const MoreDotsIcon: React.FC = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="5.5" cy="12" r="2" />
    <circle cx="12" cy="12" r="2" />
    <circle cx="18.5" cy="12" r="2" />
  </svg>
);

const MinusIcon: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
    <line x1="6" y1="12" x2="18" y2="12" />
  </svg>
);

const PlusIcon: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
    <line x1="12" y1="6" x2="12" y2="18" />
    <line x1="6" y1="12" x2="18" y2="12" />
  </svg>
);

const WhiteboardToolbar: React.FC<WhiteboardToolbarProps> = ({
  toolbarRef,
  settingsPanelRef,
  paletteVisible,
  palettePos,
  paletteScale,
  isMobileToolbar,
  mobilePaletteOffset,
  isMovingMode,
  settingsOpen,
  tool,
  color,
  width,
  canEdit,
  onShowPalette,
  onHidePalette,
  onPointerDown,
  onToggleMovingMode,
  onSelectTool,
  onToggleSettings,
  onUndo,
  onClear,
  onSelectColor,
  onChangeWidth,
  onDecreaseScale,
  onIncreaseScale,
  onResetPan,
}) => {
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const moreMenuTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (settingsOpen || !paletteVisible) {
      setMoreMenuOpen(false);
    }
  }, [settingsOpen, paletteVisible]);

  useEffect(() => {
    if (!moreMenuOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        moreMenuRef.current?.contains(target) ||
        moreMenuTriggerRef.current?.contains(target)
      ) {
        return;
      }
      setMoreMenuOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMoreMenuOpen(false);
        moreMenuTriggerRef.current?.focus();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [moreMenuOpen]);

  const handleToggleSettingsClick = () => {
    setMoreMenuOpen(false);
    onToggleSettings();
  };

  const handleToggleMoreMenu = () => {
    if (!moreMenuOpen && settingsOpen) {
      onToggleSettings();
    }
    setMoreMenuOpen((open) => !open);
  };

  const toolbarStyle: React.CSSProperties = {};
  if (!paletteVisible) {
    toolbarStyle.display = 'none';
  }
  if (isMobileToolbar) {
    toolbarStyle.left = '50%';
    toolbarStyle.top = 'auto';
    toolbarStyle.bottom = 'max(8px, env(safe-area-inset-bottom))';
    toolbarStyle.transform = `translate(calc(-50% + var(--toolbar-offset-x, ${mobilePaletteOffset.x}px)), var(--toolbar-offset-y, ${mobilePaletteOffset.y}px)) scale(${paletteScale})`;
    toolbarStyle.transformOrigin = 'center bottom';
    (toolbarStyle as React.CSSProperties & Record<string, string>)['--toolbar-offset-x'] = `${mobilePaletteOffset.x}px`;
    (toolbarStyle as React.CSSProperties & Record<string, string>)['--toolbar-offset-y'] = `${mobilePaletteOffset.y}px`;
  } else if (palettePos.left === null) {
    toolbarStyle.left = '50%';
    toolbarStyle.top = 'auto';
    toolbarStyle.bottom = `${palettePos.bottom}px`;
    toolbarStyle.transform = `translateX(-50%) scale(${paletteScale})`;
    toolbarStyle.transformOrigin = 'center bottom';
  } else {
    toolbarStyle.left = typeof palettePos.left === 'number' ? `${palettePos.left}px` : (palettePos.left as any);
    toolbarStyle.top = 'auto';
    toolbarStyle.bottom = `${palettePos.bottom}px`;
    toolbarStyle.transform = `scale(${paletteScale})`;
    toolbarStyle.transformOrigin = 'left bottom';
  }
  toolbarStyle.zIndex = 2000;

  return (
    <>
      {!paletteVisible && (
        <button
          type="button"
          className="palette-toggle"
          onClick={onShowPalette}
          title="ツールを表示"
          aria-label="ツールバーを表示"
        >
          表示
        </button>
      )}

      <div
        ref={toolbarRef}
        className="toolbar"
        data-settings-open={settingsOpen}
        aria-label="ホワイトボードツールバー"
        style={toolbarStyle}
        onPointerDown={onPointerDown}
      >
        <div className="toolbar-primary">
          <div className="tool-group toolbar-tools" role="group" aria-label="描画ツール">
            <button
              type="button"
              className={`tool-btn ${tool === 'pencil' ? 'active' : ''}`}
              onClick={() => onSelectTool('pencil')}
              title="ペン"
              aria-label="ペン"
              aria-pressed={tool === 'pencil'}
            >
              <PencilIcon size={20} />
            </button>
            <button
              type="button"
              className={`tool-btn ${tool === 'eraser' ? 'active' : ''}`}
              onClick={() => onSelectTool('eraser')}
              title="消しゴム"
              aria-label="消しゴム"
              aria-pressed={tool === 'eraser'}
            >
              <EraserIcon size={20} />
            </button>
            <button
              type="button"
              className={`tool-btn ${tool === 'text' ? 'active' : ''}`}
              onClick={() => onSelectTool('text')}
              title="テキスト入力"
              aria-label="テキスト入力"
              aria-pressed={tool === 'text'}
            >
              <TextIcon size={20} />
            </button>
          </div>

          <div className="divider" aria-hidden="true" />

          <div className="tool-group toolbar-actions" role="group" aria-label="ツールバー操作">
            <button
              type="button"
              className={`tool-btn settings-toggle ${settingsOpen ? 'active' : ''}`}
              onClick={handleToggleSettingsClick}
              aria-label={settingsOpen ? '描画設定を閉じる' : '描画設定を開く'}
              aria-expanded={settingsOpen}
              aria-controls="toolbar-settings-panel"
              title="描画設定"
            >
              <SettingsIcon size={20} />
            </button>
            <button
              type="button"
              className="tool-btn action-btn"
              onClick={onUndo}
              title="元に戻す"
              aria-label="元に戻す"
              disabled={!canEdit}
            >
              <UndoIcon size={20} />
            </button>
            <button
              ref={moreMenuTriggerRef}
              type="button"
              className={`tool-btn more-menu-toggle ${moreMenuOpen ? 'active' : ''}`}
              onClick={handleToggleMoreMenu}
              aria-label={moreMenuOpen ? 'その他の操作を閉じる' : 'その他の操作を開く'}
              aria-expanded={moreMenuOpen}
              aria-controls={moreMenuOpen ? 'toolbar-more-menu' : undefined}
              title="その他の操作"
            >
              <MoreDotsIcon />
            </button>
          </div>
        </div>

        <div
          ref={settingsPanelRef}
          id="toolbar-settings-panel"
          className="toolbar-settings"
          aria-label="描画設定"
          onPointerDown={(e) => e.stopPropagation()}
        >
          {tool !== 'eraser' && (
            <div className="tool-group settings-group" role="group" aria-label="色">
              <span className="settings-label">色</span>
              <div className="color-swatches">
                {colors.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`color-btn ${color === c ? 'active' : ''}`}
                    style={{ backgroundColor: c }}
                    onClick={() => onSelectColor(c)}
                    aria-label={`色 ${c}`}
                    aria-pressed={color === c}
                  />
                ))}
              </div>
            </div>
          )}

          <div className="tool-group settings-group" role="group" aria-label={tool === 'text' ? '文字サイズ' : '線の太さ'}>
            <label className="settings-label" htmlFor="whiteboard-width">
              {tool === 'text' ? '文字サイズ' : '太さ'}
            </label>
            <input
              id="whiteboard-width"
              type="range"
              min="2"
              max="15"
              value={width}
              onChange={(e) => onChangeWidth(parseInt(e.target.value, 10))}
              className="width-slider"
              aria-label={tool === 'text' ? '文字サイズ' : '線の太さ'}
            />
            <span className="width-label">{tool === 'text' ? `${width * 5}px` : `${width}px`}</span>
          </div>
        </div>

        {moreMenuOpen && (
          <div
            ref={moreMenuRef}
            id="toolbar-more-menu"
            className="toolbar-more-menu"
            aria-label="その他の操作"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className={`more-menu-item ${isMovingMode ? 'active' : ''}`}
              onClick={onToggleMovingMode}
              title={isMovingMode ? '移動モード: ON（パレットをドラッグ可能）' : '移動モード: OFF（クリックしてON）'}
              aria-label={isMovingMode ? 'ツールバーの移動をロック解除' : 'ツールバーの移動をロック'}
              aria-pressed={isMovingMode}
            >
              {isMovingMode ? <UnlockIcon size={18} /> : <LockIcon size={18} />}
              <span>{isMovingMode ? '移動モード：ON' : '移動モード：OFF'}</span>
            </button>

            <div className="more-menu-scale-row" role="group" aria-label="ツールバーサイズ">
              <span className="more-menu-scale-label">サイズ</span>
              <div className="more-menu-scale-controls">
                <button
                  type="button"
                  className="scale-btn"
                  onClick={onDecreaseScale}
                  title="ツールバーを小さく"
                  aria-label="ツールバーを縮小"
                >
                  <MinusIcon />
                </button>
                <span className="scale-value">{Math.round(paletteScale * 100)}%</span>
                <button
                  type="button"
                  className="scale-btn"
                  onClick={onIncreaseScale}
                  title="ツールバーを大きく"
                  aria-label="ツールバーを拡大"
                >
                  <PlusIcon />
                </button>
              </div>
            </div>

            <button
              type="button"
              className="more-menu-item"
              onClick={() => {
                setMoreMenuOpen(false);
                onResetPan();
              }}
              title="キャンバス位置をリセット"
              aria-label="キャンバス位置をリセット"
            >
              <ResetPanIcon size={18} />
              <span>位置をリセット</span>
            </button>

            <button
              type="button"
              className="more-menu-item"
              onClick={() => {
                setMoreMenuOpen(false);
                onHidePalette();
              }}
              title="ツールを非表示"
              aria-label="ツールバーを非表示"
            >
              <CloseIcon size={18} />
              <span>ツールバーを隠す</span>
            </button>

            <div className="more-menu-divider" aria-hidden="true" />

            <button
              type="button"
              className="more-menu-item more-menu-item--danger clear-btn"
              onClick={() => {
                setMoreMenuOpen(false);
                onClear();
              }}
              title="全消去"
              aria-label="全消去"
              disabled={!canEdit}
            >
              <ClearIcon size={18} />
              <span>キャンバスをクリア</span>
            </button>
          </div>
        )}
      </div>
    </>
  );
};

export default WhiteboardToolbar;
