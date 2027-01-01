import { useState } from 'react'
import type { BoardVisibility } from '../utils/appSession'

export interface AppHeaderProps {
  sidebarOpen: boolean
  selectedBoardId: string
  selectedBoardTitle: string
  selectedBoardVisibility: BoardVisibility | null
  currentRole: 'editor' | 'viewer' | null
  onToggleSidebar: () => void
  onOpenInviteModal: (boardId: string) => void
  onGoHome: () => void
  onReload: () => void
}

function AppHeader({
  sidebarOpen,
  selectedBoardId,
  selectedBoardTitle,
  selectedBoardVisibility,
  currentRole,
  onToggleSidebar,
  onOpenInviteModal,
  onGoHome,
  onReload,
}: AppHeaderProps) {
  const [boardUrlCopied, setBoardUrlCopied] = useState(false)

  const copyBoardUrl = async () => {
    const boardUrl = `${window.location.origin}${window.location.pathname}?boardId=${encodeURIComponent(selectedBoardId)}`
    try {
      if (!navigator.clipboard) throw new Error('Clipboard API is unavailable')
      await navigator.clipboard.writeText(boardUrl)
    } catch {
      const input = document.createElement('textarea')
      input.value = boardUrl
      input.style.position = 'fixed'
      input.style.opacity = '0'
      document.body.appendChild(input)
      input.select()
      const copied = document.execCommand('copy')
      document.body.removeChild(input)
      if (!copied) {
        alert('URLをコピーできませんでした。')
        return
      }
    }
    setBoardUrlCopied(true)
    window.setTimeout(() => setBoardUrlCopied(false), 2000)
  }

  return (
    <header className="app-header">
      <div className="header-left">
        <button
          className="sidebar-toggle"
          onClick={onToggleSidebar}
          aria-label="ホワイトボード一覧の表示切替"
          aria-expanded={sidebarOpen}
          title="ホワイトボード一覧の表示切替"
        >
          <span aria-hidden="true">☰</span>
        </button>
        <h1 className="app-brand">シェアホワ</h1>
        {selectedBoardId && (
          <span className="board-title-chip" title={selectedBoardTitle || selectedBoardId}>
            {selectedBoardTitle || selectedBoardId}
          </span>
        )}
      </div>
      <div className="header-actions">
        {selectedBoardId && currentRole && (
          <span
            className={`role-badge ${currentRole}`}
            title={currentRole === 'editor' ? '編集者：描画できます' : '閲覧者：閲覧のみ可能'}
          >
            {currentRole === 'editor' ? '✏️ 編集者' : '👁 閲覧者'}
          </span>
        )}
        {selectedBoardId && selectedBoardVisibility === 'private' && currentRole === 'editor' && (
          <button
            className="invite-header-btn"
            onClick={() => onOpenInviteModal(selectedBoardId)}
            title="招待リンクを共有"
          >
            <span aria-hidden="true">🔗</span><span className="header-action-label">招待</span>
          </button>
        )}
        {selectedBoardId && selectedBoardVisibility === 'public' && (
          <button
            className="invite-header-btn"
            onClick={copyBoardUrl}
            title="ボードのURLをコピー"
          >
            <span aria-hidden="true">{boardUrlCopied ? '✓' : '🔗'}</span>
            <span className="header-action-label">{boardUrlCopied ? 'コピー済み' : 'ボードのURLをコピー'}</span>
          </button>
        )}
        <button
          className="header-secondary-btn"
          onClick={onGoHome}
          title="ホームに戻る"
        >
          <span aria-hidden="true">🏠</span><span className="header-action-label">ホーム</span>
        </button>
        <button
          className="header-secondary-btn"
          onClick={onReload}
          title="ページを再読み込み"
        >
          <span aria-hidden="true">🔄</span><span className="header-action-label">更新</span>
        </button>
      </div>
    </header>
  )
}

export default AppHeader
