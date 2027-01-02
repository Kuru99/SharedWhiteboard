import React, { useLayoutEffect, useRef, useState } from 'react';

interface WhiteboardTextInputProps {
  inputRef: React.RefObject<HTMLInputElement>;
  x: number;
  y: number;
  value: string;
  color: string;
  fontSize: number;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}

const VIEWPORT_PADDING = 8;

const WhiteboardTextInput: React.FC<WhiteboardTextInputProps> = ({
  inputRef,
  x,
  y,
  value,
  color,
  fontSize,
  onChange,
  onSubmit,
  onCancel,
}) => {
  const overlayRef = useRef<HTMLDivElement>(null);
  const handledRef = useRef(false);
  const [position, setPosition] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    handledRef.current = false;
  }, [x, y]);

  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    const parent = overlay?.parentElement;
    if (!overlay || !parent) {
      setPosition({ left: x, top: y });
      return;
    }

    const parentWidth = parent.clientWidth;
    const parentHeight = parent.clientHeight;
    const overlayWidth = overlay.offsetWidth;
    const overlayHeight = overlay.offsetHeight;

    const maxLeft = Math.max(VIEWPORT_PADDING, parentWidth - overlayWidth - VIEWPORT_PADDING);
    const minTop = Math.max(VIEWPORT_PADDING, overlayHeight / 2 + VIEWPORT_PADDING);
    const maxTop = Math.max(minTop, parentHeight - overlayHeight / 2 - VIEWPORT_PADDING);

    setPosition({
      left: Math.min(Math.max(VIEWPORT_PADDING, x), maxLeft),
      top: Math.min(Math.max(minTop, y), maxTop),
    });
  }, [x, y, fontSize]);

  const handleSubmitOnce = () => {
    if (handledRef.current) return;
    handledRef.current = true;
    onSubmit();
  };

  const handleCancelOnce = () => {
    if (handledRef.current) return;
    handledRef.current = true;
    onCancel();
  };

  return (
    <div
      ref={overlayRef}
      className="text-input-overlay"
      style={{
        left: `${position.left}px`,
        top: `${position.top}px`,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <input
        ref={inputRef}
        type="text"
        value={value}
        placeholder="テキストを入力"
        aria-label="キャンバスに入力するテキスト"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            handleSubmitOnce();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            handleCancelOnce();
          }
        }}
        onBlur={handleSubmitOnce}
        autoFocus
        style={{
          color: color,
          fontSize: `${fontSize}px`,
        }}
      />
    </div>
  );
};

export default WhiteboardTextInput;
