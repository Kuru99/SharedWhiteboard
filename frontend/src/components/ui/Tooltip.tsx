import { cloneElement, useId, type ReactElement, type ReactNode } from 'react'
import './ui.css'

export type TooltipSide = 'top' | 'right' | 'bottom' | 'left'

export interface TooltipProps {
  content: ReactNode
  children: ReactElement
  side?: TooltipSide
}

export default function Tooltip({ content, children, side = 'top' }: TooltipProps) {
  const tooltipId = useId()
  const existingDescription = children.props['aria-describedby']
  const describedBy = [existingDescription, tooltipId].filter(Boolean).join(' ')
  const trigger = cloneElement(children, { 'aria-describedby': describedBy } as Record<string, string>)

  return (
    <span className={`ui-tooltip ui-tooltip--${side}`}>
      {trigger}
      <span id={tooltipId} className="ui-tooltip__content" role="tooltip">{content}</span>
    </span>
  )
}
