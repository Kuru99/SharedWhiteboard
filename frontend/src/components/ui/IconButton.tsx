import type { ButtonHTMLAttributes } from 'react'
import './ui.css'

import type { ButtonSize, ButtonVariant } from './Button'

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  size?: ButtonSize
  variant?: ButtonVariant
}

export default function IconButton({
  label,
  size = 'md',
  variant = 'ghost',
  className = '',
  type = 'button',
  ...props
}: IconButtonProps) {
  const classes = ['ui-icon-button', `ui-icon-button--${variant}`, `ui-icon-button--${size}`, className]
    .filter(Boolean)
    .join(' ')

  return <button {...props} type={type} aria-label={label} className={classes} />
}
