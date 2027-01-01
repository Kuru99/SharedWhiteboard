import React from 'react';
import { type Point, type Tool, colors } from '../types/whiteboard';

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
  // make toolbar appear above header/other UI
  toolbarStyle.zIndex = 2000;

  return (
    <>
      {/* 非表示時の再表示ボタン */}
      {!paletteVisible && (
        <button
          className="palette-toggle"
          onClick={onShowPalette}
          title="ツールを表示"
          aria-label="ツールバーを表示"
        >
          表示
        </button>
      )}

      {/* ツールバー */}
      <div
        ref={toolbarRef}
        className="toolbar"
        data-settings-open={settingsOpen}
        aria-label="ホワイトボードツールバー"
        style={toolbarStyle}
        onPointerDown={onPointerDown}
      >
        <div className="toolbar-primary">
          <div className="tool-group toolbar-utility" aria-label="ツールバー操作">
            <button
              className={`tool-btn utility-btn ${isMovingMode ? 'active' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggleMovingMode();
              }}
              title={isMovingMode ? '移動モード: ON（パレットをドラッグ可能）' : '移動モード: OFF（クリックしてON）'}
              aria-label={isMovingMode ? 'ツールバーの移動をロック解除' : 'ツールバーの移動をロック'}
              aria-pressed={isMovingMode}
            >
              <span aria-hidden="true">{isMovingMode ? '🔓' : '🔒'}</span>
            </button>
            <button
              className="tool-btn utility-btn"
              onClick={onHidePalette}
              title="ツールを非表示"
              aria-label="ツールバーを非表示"
            >
              <span aria-hidden="true">×</span>
            </button>
          </div>

          <div className="divider" />

          <div className="tool-group toolbar-tools" aria-label="描画ツール">
            <button className={`tool-btn ${tool === 'pencil' ? 'active' : ''}`} onClick={() => onSelectTool('pencil')} title="ペン" aria-label="ペン" aria-pressed={tool === 'pencil'}>
              <span aria-hidden="true">✏️</span><span className="tool-label">ペン</span>
            </button>
            <button className={`tool-btn ${tool === 'eraser' ? 'active' : ''}`} onClick={() => onSelectTool('eraser')} title="消しゴム" aria-label="消しゴム" aria-pressed={tool === 'eraser'}>
              <span aria-hidden="true">🧽</span><span className="tool-label">消しゴム</span>
            </button>
            <button className={`tool-btn ${tool === 'text' ? 'active' : ''}`} onClick={() => onSelectTool('text')} title="テキスト入力" aria-label="テキスト入力" aria-pressed={tool === 'text'}>
              <span aria-hidden="true">🔤</span><span className="tool-label">テキスト</span>
            </button>
          </div>

          <button
            className={`tool-btn settings-toggle ${settingsOpen ? 'active' : ''}`}
            onClick={onToggleSettings}
            aria-label={settingsOpen ? '描画設定を閉じる' : '描画設定を開く'}
            aria-expanded={settingsOpen}
            title="描画設定"
          >
            <span aria-hidden="true">⚙</span><span className="tool-label">設定</span>
          </button>

          <div className="toolbar-actions">
            <button className="action-btn" onClick={onUndo} title="元に戻す" aria-label="元に戻す" disabled={!canEdit}>
              <span aria-hidden="true">↩</span><span className="action-label">元に戻す</span>
            </button>
            <button className="clear-btn" onClick={onClear} title="全消去" aria-label="全消去" disabled={!canEdit}>
              <span aria-hidden="true">⌫</span><span className="action-label">全消去</span>
            </button>
          </div>
        </div>

        <div ref={settingsPanelRef} className="toolbar-settings" aria-label="描画設定">
          {tool !== 'eraser' && (
            <div className="tool-group settings-group" aria-label="色">
              <span className="settings-label">色</span>
              {colors.map((c) => (
                <button key={c} className={`color-btn ${color === c ? 'active' : ''}`} style={{ backgroundColor: c }} onClick={() => onSelectColor(c)} aria-label={`色 ${c}`} aria-pressed={color === c} />
              ))}
            </div>
          )}

          <div className="tool-group settings-group" aria-label={tool === 'text' ? '文字サイズ' : '線の太さ'}>
            <label className="settings-label" htmlFor="whiteboard-width">{tool === 'text' ? '文字サイズ' : '太さ'}</label>
            <input id="whiteboard-width" type="range" min="2" max="15" value={width} onChange={(e) => onChangeWidth(parseInt(e.target.value, 10))} className="width-slider" aria-label={tool === 'text' ? '文字サイズ' : '線の太さ'} />
            <span className="width-label">{tool === 'text' ? `${width * 5}px` : `${width}px`}</span>
          </div>

          <div className="tool-group settings-group zoom-controls" aria-label="ツールバーサイズ">
            <button className="scale-btn" onClick={onDecreaseScale} title="ツールバーを小さく" aria-label="ツールバーを縮小">−</button>
            <span className="scale-value">{Math.round(paletteScale * 100)}%</span>
            <button className="scale-btn" onClick={onIncreaseScale} title="ツールバーを大きく" aria-label="ツールバーを拡大">＋</button>
          </div>

          <button className="action-btn reset-btn" onClick={onResetPan} title="キャンバス位置をリセット" aria-label="キャンバス位置をリセット">
            <span aria-hidden="true">⌖</span><span className="action-label">位置リセット</span>
          </button>
        </div>
      </div>
    </>
  );
};

export default WhiteboardToolbar;
