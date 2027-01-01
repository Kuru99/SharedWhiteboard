import { useCallback, useEffect, useRef, useState } from 'react';
import type { BoardElement } from '../types/whiteboard';
import {
  type IncomingDrawStepData,
  type IncomingTextData,
  applyIncomingDrawStep,
  applyIncomingText,
  applyIncomingUndo,
} from '../utils/whiteboardElements';

export const useWhiteboardElements = () => {
  const [elements, setElements] = useState<BoardElement[]>([]);
  const elementsRef = useRef<BoardElement[]>([]);

  // Refをstateと同期（RAFループから参照するため）
  useEffect(() => {
    elementsRef.current = elements;
  }, [elements]);

  const clearElements = useCallback(() => {
    setElements([]);
    elementsRef.current = [];
  }, []);

  const handleIncomingDrawStep = useCallback((data: IncomingDrawStepData) => {
    setElements((prev) => applyIncomingDrawStep(prev, data));
  }, []);

  const handleIncomingText = useCallback((data: IncomingTextData) => {
    setElements((prev) => applyIncomingText(prev, data));
  }, []);

  const handleIncomingUndo = useCallback((id: string, undoOwner: string, undoId: string) => {
    setElements((prev) => applyIncomingUndo(prev, id, undoOwner, undoId));
  }, []);

  const handleIncomingClear = useCallback(() => {
    setElements([]);
  }, []);

  return {
    elements,
    setElements,
    elementsRef,
    clearElements,
    handleIncomingDrawStep,
    handleIncomingText,
    handleIncomingUndo,
    handleIncomingClear,
  };
};
