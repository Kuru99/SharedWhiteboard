import { useId, type InputHTMLAttributes, type ReactNode } from 'react'
import './ui.css'

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: ReactNode
  hint?: ReactNode
  error?: ReactNode
}

export default function Input({
  id,
  label,
  hint,
  error,
  className = '',
  ...props
}: InputProps) {
  const generatedId = useId()
  const inputId = id ?? `ui-input-${generatedId}`
  const hintId = hint && !error ? `${inputId}-hint` : undefined
  const errorId = error ? `${inputId}-error` : undefined
  const describedBy = [props['aria-describedby'], hintId, errorId].filter(Boolean).join(' ') || undefined

  return (
    <div className="ui-field">
      {label && <label className="ui-field__label" htmlFor={inputId}>{label}</label>}
      <input
        {...props}
        id={inputId}
        className={['ui-input', error && 'ui-input--error', className].filter(Boolean).join(' ')}
        aria-invalid={error ? true : props['aria-invalid']}
        aria-describedby={describedBy}
      />
      {hint && !error && <div id={hintId} className="ui-field__hint">{hint}</div>}
      {error && <div id={errorId} className="ui-field__error" role="alert">{error}</div>}
    </div>
  )
}
