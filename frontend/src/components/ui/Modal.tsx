import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CloseIcon } from './HandDrawnIcons'
import './ui.css'

export type ModalSize = 'sm' | 'md' | 'lg'

export interface ModalProps {
  open: boolean
  onClose: () => void
  title?: ReactNode
  /** Used when the modal has no visible title. */
  ariaLabel?: string
  children: ReactNode
  footer?: ReactNode
  size?: ModalSize
}

const focusableSelector = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

// A small shared stack makes only the top-most modal respond to keyboard input.
const modalStack: HTMLElement[] = []

interface InertEntry {
  count: number
  wasInert: boolean
}

const inertEntries = new WeakMap<HTMLElement, InertEntry>()
const nonInteractiveTags = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'TEMPLATE'])

/**
 * Marks siblings along the ancestor chain up to document.body as inert,
 * preserving pre-existing inert state and handling nested/StrictMode effects via ref-counting.
 */
export function acquireInertBackground(activeElement: HTMLElement): () => void {
  const lockedElements: HTMLElement[] = []
  let current: HTMLElement | null = activeElement

  while (current && current !== document.body) {
    const parent: HTMLElement | null = current.parentElement
    if (!parent) break

    for (const child of Array.from(parent.children)) {
      if (child === current || !(child instanceof HTMLElement)) continue
      if (nonInteractiveTags.has(child.tagName)) continue

      const existing = inertEntries.get(child)
      if (existing) {
        existing.count += 1
      } else {
        inertEntries.set(child, {
          count: 1,
          wasInert: child.hasAttribute('inert'),
        })
        child.setAttribute('inert', '')
      }
      lockedElements.push(child)
    }

    current = parent
  }

  let released = false
  return () => {
    if (released) return
    released = true

    for (const element of lockedElements) {
      const entry = inertEntries.get(element)
      if (!entry) continue

      entry.count -= 1
      if (entry.count <= 0) {
        inertEntries.delete(element)
        if (!entry.wasInert) {
          element.removeAttribute('inert')
        }
      }
    }
  }
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(focusableSelector)).filter((element) => {
    if (element.getAttribute('aria-disabled') === 'true') return false
    if (element.getAttribute('aria-hidden') === 'true') return false
    if (element.tabIndex < 0) return false
    if (element.getClientRects().length === 0) return false
    return getComputedStyle(element).visibility !== 'hidden'
  })
}

export default function Modal({
  open,
  onClose,
  title,
  ariaLabel,
  children,
  footer,
  size = 'md',
}: ModalProps) {
  const titleId = useId()
  const dialogRef = useRef<HTMLElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const hasTitle = Boolean(title)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!open) return undefined

    const dialog = dialogRef.current
    if (!dialog) return undefined

    const activeElement = document.activeElement
    previousFocusRef.current = activeElement instanceof HTMLElement && activeElement !== document.body
      ? activeElement
      : null

    modalStack.push(dialog)
    const releaseBackgroundInert = acquireInertBackground(dialog)

    const focusInitialElement = () => {
      // Respect an autofocus element or focus already placed inside the dialog.
      if (dialog.contains(document.activeElement)) return

      const autofocusElement = dialog.querySelector<HTMLElement>('[autofocus]')
      const focusableElements = getFocusableElements(dialog)
      const initialElement = autofocusElement && focusableElements.includes(autofocusElement)
        ? autofocusElement
        : focusableElements[0]

      if (initialElement) {
        initialElement.focus({ preventScroll: true })
      } else {
        dialog.focus({ preventScroll: true })
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (modalStack[modalStack.length - 1] !== dialog) return

      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current()
        return
      }

      if (event.key !== 'Tab') return

      const focusableElements = getFocusableElements(dialog)
      if (focusableElements.length === 0) {
        event.preventDefault()
        dialog.focus({ preventScroll: true })
        return
      }

      const firstElement = focusableElements[0]
      const lastElement = focusableElements[focusableElements.length - 1]
      const currentElement = document.activeElement

      if (!dialog.contains(currentElement)) {
        event.preventDefault()
        firstElement.focus({ preventScroll: true })
      } else if (event.shiftKey && currentElement === firstElement) {
        event.preventDefault()
        lastElement.focus({ preventScroll: true })
      } else if (!event.shiftKey && currentElement === lastElement) {
        event.preventDefault()
        firstElement.focus({ preventScroll: true })
      }
    }

    document.addEventListener('keydown', handleKeyDown, true)
    focusInitialElement()

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
      releaseBackgroundInert()

      const stackIndex = modalStack.indexOf(dialog)
      const wasTopMost = stackIndex === modalStack.length - 1
      if (stackIndex !== -1) modalStack.splice(stackIndex, 1)

      if (wasTopMost && previousFocusRef.current?.isConnected) {
        previousFocusRef.current.focus({ preventScroll: true })
      }
    }
  }, [open])

  if (!open) return null

  return createPortal(
    <div className="ui-modal-overlay" onMouseDown={onClose}>
      <section
        ref={dialogRef}
        className={`ui-modal ui-modal--${size}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={hasTitle ? titleId : undefined}
        aria-label={hasTitle ? undefined : (ariaLabel || 'ダイアログ')}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="ui-modal__header">
          {hasTitle && <h2 id={titleId} className="ui-modal__title">{title}</h2>}
          <button className="ui-modal__close" type="button" onClick={onClose} aria-label="閉じる">
            <CloseIcon size={18} />
          </button>
        </header>
        <div className="ui-modal__body">{children}</div>
        {footer && <footer className="ui-modal__footer">{footer}</footer>}
      </section>
    </div>,
    document.body,
  )
}
