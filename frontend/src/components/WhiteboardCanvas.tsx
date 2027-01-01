import React from 'react';

interface WhiteboardCanvasProps {
  canvasRef: React.RefObject<HTMLCanvasElement>;
  cursor: React.CSSProperties['cursor'];
  onPointerDown: React.PointerEventHandler<HTMLCanvasElement>;
  onPointerMove: React.PointerEventHandler<HTMLCanvasElement>;
  onPointerUp: React.PointerEventHandler<HTMLCanvasElement>;
  onPointerCancel: React.PointerEventHandler<HTMLCanvasElement>;
  onLostPointerCapture: React.PointerEventHandler<HTMLCanvasElement>;
  onWheel: React.WheelEventHandler<HTMLCanvasElement>;
  onClick: React.MouseEventHandler<HTMLCanvasElement>;
}

const WhiteboardCanvas: React.FC<WhiteboardCanvasProps> = ({
  canvasRef,
  cursor,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onLostPointerCapture,
  onWheel,
  onClick,
}) => {
  return (
    <canvas
      ref={canvasRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onLostPointerCapture}
      onContextMenu={(e) => e.preventDefault()}
      onWheel={onWheel}
      onClick={onClick}
      className="whiteboard-canvas"
      style={{ cursor }}
    />
  );
};

export default WhiteboardCanvas;
