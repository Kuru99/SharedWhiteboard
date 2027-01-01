import React from 'react';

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
  return (
    <div
      className="text-input-overlay"
      style={{
        left: `${x}px`,
        top: `${y}px`,
      }}
    >
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onSubmit();
          if (e.key === 'Escape') onCancel();
        }}
        onBlur={onSubmit}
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
