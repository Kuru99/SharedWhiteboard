import { useEffect, useRef, useState } from 'react'
import { acquireInertBackground } from './ui/Modal'

export interface WelcomeScreenProps {
  onCreateBoard?: () => void
  onOpenBoardList?: () => void
}

function WelcomeScreen({ onCreateBoard, onOpenBoardList }: WelcomeScreenProps) {
  const [tutorialOpen, setTutorialOpen] = useState(false)
  const [detailsExpanded, setDetailsExpanded] = useState(false)
  const tutorialTriggerRef = useRef<HTMLButtonElement>(null)
  const tutorialCloseRef = useRef<HTMLButtonElement>(null)
  const modalContentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!tutorialOpen) return

    const modal = modalContentRef.current
    if (!modal) return

    const releaseBackgroundInert = acquireInertBackground(modal)
    tutorialCloseRef.current?.focus({ preventScroll: true })

    const handleKeyDown = (event: KeyboardEvent) => {
      if (modal.closest('[inert]')) return

      if (event.key === 'Escape') {
        setTutorialOpen(false)
        return
      }

      if (event.key !== 'Tab') return

      const focusable = Array.from(
        modal.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      )
      if (focusable.length === 0) {
        event.preventDefault()
        return
      }

      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement

      if (event.shiftKey) {
        if (active === first || !modal.contains(active)) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last || !modal.contains(active)) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      releaseBackgroundInert()
      if (tutorialTriggerRef.current?.isConnected) {
        tutorialTriggerRef.current.focus({ preventScroll: true })
      }
    }
  }, [tutorialOpen])

  const closeTutorial = () => {
    setTutorialOpen(false)
  }

  return (
    <div className="welcome-screen">
      <h2 className="welcome-title">シェアホワ</h2>
      <p className="welcome-subtitle">一緒に描いて，アイデアを共有しよう。</p>

      <div className="welcome-actions">
        <button
          type="button"
          className="welcome-action-btn welcome-action-btn--primary"
          onClick={onCreateBoard}
        >
          新しいボードを作成する
        </button>
        <button
          type="button"
          className="welcome-action-btn welcome-action-btn--secondary"
          onClick={onOpenBoardList}
        >
          既存のボードを選択する
        </button>
      </div>

      <button
        ref={tutorialTriggerRef}
        type="button"
        className="tutorial-link-btn"
        onClick={() => {
          setDetailsExpanded(false)
          setTutorialOpen(true)
        }}
      >
        操作チュートリアルを見る
      </button>

      {tutorialOpen && (
        <div
          className="tutorial-modal-overlay"
          onClick={closeTutorial}
        >
          <div
            ref={modalContentRef}
            className="tutorial-modal-content"
            role="dialog"
            aria-modal="true"
            aria-labelledby="tutorial-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="tutorial-modal-title">基本操作</h3>
            <ol className="tutorial-steps">
              <li>
                <strong>ボードを選ぶ・作る</strong>
                <span>ボードを選択して共同作業を始めます。</span>
              </li>
              <li>
                <strong>描く・消す</strong>
                <span>ペンや消しゴムで自由に描画できます。</span>
              </li>
              <li>
                <strong>人を招待する</strong>
                <span>招待リンクを共有して一緒に作業できます。</span>
              </li>
            </ol>

            <button
              type="button"
              className="tutorial-expand-btn"
              onClick={() => setDetailsExpanded((expanded) => !expanded)}
              aria-expanded={detailsExpanded}
              aria-controls="tutorial-details"
            >
              {detailsExpanded ? '詳しい操作を閉じる' : '詳しい操作を見る'}
            </button>

            {detailsExpanded && (
              <div id="tutorial-details" className="tutorial-details">
                <ul className="tutorial-list">
                  <li><strong>パブリック / プライベート：</strong>ボード作成時に公開範囲を選択できます。パブリックはリンクを知っている人が利用でき，プライベートはパスワードで入室します。</li>
                  <li><strong>編集者 / 閲覧者：</strong>編集者は描画・消去ができ，閲覧者は閲覧のみ可能です。</li>
                  <li><strong>招待リンク：</strong>編集者はヘッダーの「招待」ボタンから招待URLを共有できます。</li>
                  <li><strong>パレットの移動・非表示：</strong>パレット内の移動ロックボタンを押すと自由にドラッグ移動できます。邪魔な時は「非表示」で隠し，元のボタンで再表示できます。</li>
                  <li><strong>画面の移動：</strong>PCは右クリック（または中クリック・Alt＋左クリック）ドラッグ，スマホは2本指ドラッグで画面を移動できます。</li>
                  <li><strong>ペン・消しゴム：</strong>ツールバーのペン・消しゴムボタンでそれぞれ描画モードと消しゴムモードに切り替わります。</li>
                  <li><strong>テキスト入力：</strong>テキスト入力ボタンをタップすると，文字をキーボード入力できます。</li>
                </ul>
              </div>
            )}

            <button
              ref={tutorialCloseRef}
              type="button"
              className="tutorial-close-btn"
              onClick={closeTutorial}
            >
              閉じる
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default WelcomeScreen
