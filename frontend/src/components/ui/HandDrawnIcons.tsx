import type { SVGProps } from 'react';

export interface HandDrawnIconProps extends SVGProps<SVGSVGElement> {
  size?: number;
}

const getBaseProps = ({ size = 20, ...props }: HandDrawnIconProps): SVGProps<SVGSVGElement> => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': props['aria-label'] ? undefined : true,
  ...props,
});

export function MenuIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2.1} {...getBaseProps(props)}>
      <path d="M4.2 6.8 Q12 6.1 19.8 6.9" />
      <path d="M4.4 12.1 Q12.3 11.4 19.6 12.2" />
      <path d="M4.1 17.3 Q11.8 16.7 19.9 17.4" />
    </svg>
  );
}

export function PencilIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2} {...getBaseProps(props)}>
      <path
        d="M14.7 4.7 L19.2 9.1 Q19.7 9.6 19.1 10.2 L9.7 19.2 L4.4 20.1 L5.4 14.8 L14.1 5.1 Q14.4 4.5 14.7 4.7 Z"
        fill="var(--color-icon-fill, #dceadf)"
        fillOpacity={0.75}
      />
      <path d="M12.9 6.6 Q15.3 8.7 17.3 11" />
      <path d="M5.6 14.9 Q7.6 16.7 9.5 19" />
      <path d="M12.8 19.8 Q16.2 19.3 19.7 19.9" />
    </svg>
  );
}

export function EyeIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2} {...getBaseProps(props)}>
      <path
        d="M2.6 12.1 Q12 4.6 21.4 12.1 Q12 19.4 2.6 12.1 Z"
        fill="var(--color-icon-fill, #dceadf)"
        fillOpacity={0.65}
      />
      <circle cx={12} cy={12} r={2.9} fill="var(--color-surface, #ffffff)" />
      <circle cx={12.1} cy={11.9} r={1.1} fill="currentColor" stroke="none" />
    </svg>
  );
}

export function LinkIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2.1} {...getBaseProps(props)}>
      <path d="M10.1 13.8 L13.9 10.1" />
      <path d="M9.4 16.2 L7.6 17.9 Q4.8 20.1 3.7 17.4 Q2.7 15.1 5.1 13 L7.6 10.6 Q9.8 8.8 11.7 10.4" />
      <path d="M14.6 7.8 L16.4 6.1 Q19.2 3.9 20.3 6.6 Q21.3 8.9 18.9 11 L16.4 13.4 Q14.2 15.2 12.3 13.6" />
    </svg>
  );
}

export function CheckIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2.4} {...getBaseProps(props)}>
      <circle
        cx={12}
        cy={12}
        r={9.1}
        fill="var(--color-icon-fill, #dceadf)"
        fillOpacity={0.75}
        strokeOpacity={0.45}
      />
      <path d="M7.3 12.3 Q9.4 14.8 10.5 16 Q13.7 11.3 17.1 8.1" />
    </svg>
  );
}

export function HomeIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2} {...getBaseProps(props)}>
      <path d="M3.5 10.9 Q11.8 4.1 20.5 10.8" />
      <path
        d="M5.6 10.2 L5.9 19.3 Q12 19.9 18.2 19.2 L18.4 10.1"
        fill="var(--color-icon-fill, #dceadf)"
        fillOpacity={0.65}
      />
      <path
        d="M10.1 19.3 L10.2 14.2 Q12 13.4 13.9 14.2 L14 19.3"
        fill="var(--color-surface, #ffffff)"
      />
    </svg>
  );
}

export function RefreshIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2.1} {...getBaseProps(props)}>
      <path d="M19.3 10.1 A7.6 7.6 0 0 0 6.2 7.2 L4.4 9.1" />
      <path d="M4.3 5.2 L4.3 9.2 L8.3 9.1" />
      <path d="M4.7 13.9 A7.6 7.6 0 0 0 17.8 16.8 L19.6 14.9" />
      <path d="M19.7 18.8 L19.7 14.8 L15.7 14.9" />
    </svg>
  );
}

export function LockIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2} {...getBaseProps(props)}>
      <rect
        x={5.2}
        y={10.4}
        width={13.6}
        height={9.6}
        rx={2.6}
        fill="var(--color-icon-fill, #dceadf)"
        fillOpacity={0.75}
      />
      <path d="M8.1 10.4 L8.2 7.5 Q8.4 3.9 12 3.9 Q15.6 3.9 15.8 7.5 L15.9 10.4" />
      <circle cx={12} cy={14.7} r={1.2} fill="currentColor" stroke="none" />
      <path d="M12 15.6 L12 17.2" />
    </svg>
  );
}

export function UnlockIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2} {...getBaseProps(props)}>
      <rect
        x={5.2}
        y={10.4}
        width={13.6}
        height={9.6}
        rx={2.6}
        fill="var(--color-icon-fill, #dceadf)"
        fillOpacity={0.75}
      />
      <path d="M8.2 10.4 L8.2 7.4 Q8.4 3.9 12 3.9 Q14.8 3.9 15.5 6.3" />
      <circle cx={12} cy={14.7} r={1.2} fill="currentColor" stroke="none" />
      <path d="M12 15.6 L12 17.2" />
    </svg>
  );
}

export function CloseIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2.2} {...getBaseProps(props)}>
      <path d="M6.4 6.5 Q12.1 11.9 17.6 17.6" />
      <path d="M17.5 6.3 Q11.8 12.1 6.3 17.7" />
    </svg>
  );
}

export function EraserIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2} {...getBaseProps(props)}>
      <path
        d="M8.2 19.3 L4.1 15.2 Q3.3 14.3 4.2 13.4 L13.4 4.5 Q14.3 3.7 15.2 4.6 L19.7 9.1 Q20.5 10 19.6 10.9 L11.1 19.3 Z"
        fill="var(--color-surface, #ffffff)"
      />
      <path
        d="M9.6 8.3 L15.5 14.2 L11.1 19.3 L8.2 19.3 L4.1 15.2 Z"
        fill="var(--color-icon-fill, #dceadf)"
        fillOpacity={0.85}
      />
      <path d="M8.2 19.3 Q14.2 19.5 19.9 19.2" />
    </svg>
  );
}

export function TextIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2.2} {...getBaseProps(props)}>
      <path d="M5.1 6.3 Q12 5.7 18.9 6.3" />
      <path d="M5.1 6.3 L5.2 8.4" />
      <path d="M18.9 6.3 L18.8 8.4" />
      <path d="M12.1 6.2 Q11.8 12.6 12 18.7" />
      <path d="M9.2 18.8 Q12 18.4 14.8 18.8" />
    </svg>
  );
}

export function SettingsIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2} {...getBaseProps(props)}>
      <circle cx={12} cy={12} r={3.1} fill="var(--color-surface, #ffffff)" />
      <path
        d="M12 3.4 L12.4 5.6 Q14.1 5.9 15.4 6.8 L17.3 5.7 L19.1 7.6 L17.9 9.4 Q18.6 10.8 18.5 12.3 L20.4 13.4 L19.6 16 L17.4 15.9 Q16.6 17.2 15.3 18 L15.8 20.1 L13.2 20.9 L12 19 Q10.4 19.1 9 18.4 L7.4 19.9 L5.2 18.3 L6.1 16.2 Q5.2 14.9 4.9 13.4 L2.9 12.7 L3.4 10 L5.6 9.8 Q6.3 8.3 7.5 7.2 L6.7 5.2 L9.2 4.1 L10.4 5.9 Q11.2 5.6 12 5.6"
        fill="var(--color-icon-fill, #dceadf)"
        fillOpacity={0.6}
      />
    </svg>
  );
}

export function UndoIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2.1} {...getBaseProps(props)}>
      <path d="M8.8 6.4 L4.7 10.3 L8.9 14.1" />
      <path d="M5.2 10.3 L13.8 10.2 Q18.8 10.4 18.9 14.6 Q18.9 18.4 14.1 18.7 L10.8 18.6" />
    </svg>
  );
}

export function ClearIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2} {...getBaseProps(props)}>
      <path d="M4.6 7.4 Q12 6.8 19.4 7.4" />
      <path d="M9.1 7.1 L9.3 4.8 Q12 4.2 14.7 4.8 L14.9 7.1" />
      <path
        d="M6.4 7.4 L7.2 19 Q7.5 20.1 8.8 20.1 L15.2 20.1 Q16.5 20.1 16.8 19 L17.6 7.4"
        fill="currentColor"
        fillOpacity={0.14}
      />
      <path d="M10.2 10.8 L10.4 16.5" />
      <path d="M13.8 10.8 L13.6 16.5" />
    </svg>
  );
}

export function ResetPanIcon(props: HandDrawnIconProps) {
  return (
    <svg strokeWidth={2} {...getBaseProps(props)}>
      <circle
        cx={12}
        cy={12}
        r={5.8}
        fill="var(--color-icon-fill, #dceadf)"
        fillOpacity={0.65}
      />
      <circle cx={12} cy={12} r={1.5} fill="currentColor" stroke="none" />
      <path d="M12 2.8 L12 6.2" />
      <path d="M12 17.8 L12 21.2" />
      <path d="M2.8 12 L6.2 12" />
      <path d="M17.8 12 L21.2 12" />
    </svg>
  );
}
