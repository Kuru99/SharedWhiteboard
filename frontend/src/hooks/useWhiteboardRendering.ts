import { useEffect } from 'react';
import type React from 'react';
import type { BoardElement, LineElement, Point } from '../types/whiteboard';
import { renderWhiteboardCanvas } from '../utils/canvasRenderer';

export interface UseWhiteboardRenderingOptions {
  canvasRef: React.RefObject<HTMLCanvasElement>;
  elements: BoardElement[];
  elementsRef: React.MutableRefObject<BoardElement[]>;
  panOffset: Point;
  panOffsetRef: React.MutableRefObject<Point>;
  currentStrokeRef: React.MutableRefObject<LineElement | null>;
}

export const useWhiteboardRendering = ({
  canvasRef,
  elements,
  elementsRef,
  panOffset,
  panOffsetRef,
  currentStrokeRef,
}: UseWhiteboardRenderingOptions) => {
  // Refをstateと同期（RAFループから参照するため）
  useEffect(() => {
    elementsRef.current = elements;
  }, [elements, elementsRef]);

  useEffect(() => {
    panOffsetRef.current = panOffset;
  }, [panOffset, panOffsetRef]);

  // RAFレンダーループ（Reactのレンダーサイクルと独立して60fps描画）
  useEffect(() => {
    let rafId: number | null = null;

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
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [canvasRef, elementsRef, currentStrokeRef, panOffsetRef]);
};
