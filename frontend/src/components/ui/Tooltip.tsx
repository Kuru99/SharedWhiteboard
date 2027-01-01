import { cloneElement, useId, useState, type FocusEvent, type PointerEvent, type ReactElement, type ReactNode } from 'react'
import './ui.css'

export type TooltipSide = 'top' | 'right' | 'bottom' | 'left'

export interface TooltipProps {
  content: ReactNode
  children: ReactElement
  side?: TooltipSide
}

export default function Tooltip({ content, children, side = 'top' }: TooltipProps) {
  const tooltipId = useId()
  const [touchVisible, setTouchVisible] = useState(false)
  const existingDescription = children.props['aria-describedby']
  const describedBy = [existingDescription, tooltipId].filter(Boolean).join(' ')
  const trigger = cloneElement(children, { 'aria-describedby': describedBy } as Record<string, string>)

  const handlePointerDown = (event: PointerEvent<HTMLSpanElement>) => {
    if (event.pointerType === 'touch') setTouchVisible(true)
  }

  const handleBlur = (event: FocusEvent<HTMLSpanElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setTouchVisible(false)
  }

  return (
    <span
      className={`ui-tooltip ui-tooltip--${side}${touchVisible ? ' ui-tooltip--touch-visible' : ''}`}
      onPointerDown={handlePointerDown}
      onBlur={handleBlur}
    >
      {trigger}
      <span id={tooltipId} className="ui-tooltip__content" role="tooltip">{content}</span>
    </span>
  )
}
