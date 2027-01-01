import { useEffect } from 'react';
import type React from 'react';
import { type Tool, colors } from '../types/whiteboard';

export interface UseWhiteboardKeyboardShortcutsOptions {
  boardId: string;
  onUndo: () => void;
  onSelectTool: (tool: Tool) => void;
  setColor: React.Dispatch<React.SetStateAction<string>>;
  setWidth: React.Dispatch<React.SetStateAction<number>>;
}

export const useWhiteboardKeyboardShortcuts = ({
  boardId,
  onUndo,
  onSelectTool,
  setColor,
  setWidth,
}: UseWhiteboardKeyboardShortcutsOptions) => {
  useEffect(() => {
    // グローバルキーボードショートカット
    const handleKeyDown = (e: KeyboardEvent) => {
      // 入力フィールドフォーカス中はショートカットを無視
      if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'TEXTAREA') {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        onUndo();
      } else if (e.key === 'Escape') {
        onSelectTool('pencil');
      } else if (e.key.toLowerCase() === 'p') {
        onSelectTool('pencil');
      } else if (e.key.toLowerCase() === 'e') {
        onSelectTool('eraser');
      } else if (e.key.toLowerCase() === 't') {
        onSelectTool('text');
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
  }, [boardId, onUndo, onSelectTool, setColor, setWidth]);
};
