import { useEffect } from 'react';
import type React from 'react';
import type { BoardElement, LineElement, Point } from '../types/whiteboard';
import { renderWhiteboardCanvas } from '../utils/canvasRenderer';

export interface UseWhiteboardRenderingOptions {
  boardId: string;
  canvasRef: React.RefObject<HTMLCanvasElement>;
  elementsRef: React.MutableRefObject<BoardElement[]>;
  panOffset: Point;
  panOffsetRef: React.MutableRefObject<Point>;
  currentStrokeRef: React.MutableRefObject<LineElement | null>;
}

export const useWhiteboardRendering = ({
  boardId,
  canvasRef,
  elementsRef,
  panOffset,
  panOffsetRef,
  currentStrokeRef,
}: UseWhiteboardRenderingOptions) => {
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
  }, [boardId, canvasRef]);

  // Refをstateと同期（RAFループから参照するため）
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
