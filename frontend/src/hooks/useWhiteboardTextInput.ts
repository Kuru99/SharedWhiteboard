import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import type { BoardElement, TextElement } from '../types/whiteboard';
import type { OutgoingWhiteboardMessage } from './useWhiteboardConnection';
import type { CanvasTextInputPosition } from './useWhiteboardInteraction';

export interface UseWhiteboardTextInputOptions {
  color: string;
  width: number;
  canEdit: () => boolean;
  sendMessage: (payload: OutgoingWhiteboardMessage) => boolean;
  undoOwnerRef: React.MutableRefObject<string>;
  setElements: React.Dispatch<React.SetStateAction<BoardElement[]>>;
}

export const useWhiteboardTextInput = ({
  color,
  width,
  canEdit,
  sendMessage,
  undoOwnerRef,
  setElements,
}: UseWhiteboardTextInputOptions) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [textInput, setTextInput] = useState<CanvasTextInputPosition | null>(null);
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

  const openTextInput = (position: CanvasTextInputPosition) => {
    setTextInput(position);
    setTextValue('');
  };

  const cancelTextInput = () => {
    setTextInput(null);
  };

  const resetTextInput = () => {
    setTextInput(null);
    setTextValue('');
  };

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

  return {
    inputRef,
    textInput,
    textValue,
    setTextValue,
    openTextInput,
    cancelTextInput,
    resetTextInput,
    submitText,
  };
};
