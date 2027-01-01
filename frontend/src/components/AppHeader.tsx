import { useState } from 'react'
import { connectionStatusLabels, type ConnectionStatus } from '../types/whiteboard'
import type { BoardVisibility } from '../utils/appSession'
import {
  CheckIcon,
  EyeIcon,
  HomeIcon,
  LinkIcon,
  MenuIcon,
  PencilIcon,
  RefreshIcon,
} from './ui'

export interface AppHeaderProps {
  sidebarOpen: boolean
  selectedBoardId: string
  selectedBoardTitle: string
  selectedBoardVisibility: BoardVisibility | null
  currentRole: 'editor' | 'viewer' | null
  connectionStatus?: ConnectionStatus | null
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
  connectionStatus = null,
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
          type="button"
          className="sidebar-toggle"
          onClick={onToggleSidebar}
          aria-label="ホワイトボード一覧の表示切替"
          aria-expanded={sidebarOpen}
          title="ホワイトボード一覧の表示切替"
        >
          <MenuIcon size={18} />
        </button>
        <h1 className="app-brand">シェアホワ</h1>
        {selectedBoardId && (
          <span className="board-title-chip" title={selectedBoardTitle || selectedBoardId}>
            {selectedBoardTitle || selectedBoardId}
          </span>
        )}
      </div>
      <div className="header-actions">
        {selectedBoardId && connectionStatus && (
          <span
            className={`header-connection-status ${connectionStatus}`}
            data-connection-state={connectionStatus}
            role="status"
            aria-live="polite"
            title={`接続状態：${connectionStatusLabels[connectionStatus]}`}
          >
            <span className="connection-status-dot" aria-hidden="true" />
            <span className="connection-status-text">{connectionStatusLabels[connectionStatus]}</span>
          </span>
        )}
        {selectedBoardId && currentRole && (
          <span
            className={`role-badge ${currentRole}`}
            title={currentRole === 'editor' ? '編集者：描画できます' : '閲覧者：閲覧のみ可能'}
          >
            {currentRole === 'editor' ? <PencilIcon size={14} /> : <EyeIcon size={14} />}
            <span>{currentRole === 'editor' ? '編集者' : '閲覧者'}</span>
          </span>
        )}
        {selectedBoardId && selectedBoardVisibility === 'private' && currentRole === 'editor' && (
          <button
            type="button"
            className="invite-header-btn"
            onClick={() => onOpenInviteModal(selectedBoardId)}
            aria-label="招待リンクを共有"
            title="招待リンクを共有"
          >
            <LinkIcon size={16} />
            <span className="header-action-label">招待</span>
          </button>
        )}
        {selectedBoardId && selectedBoardVisibility === 'public' && (
          <button
            type="button"
            className="invite-header-btn"
            onClick={copyBoardUrl}
            aria-label={boardUrlCopied ? 'コピー済み' : 'ボードのURLをコピー'}
            title="ボードのURLをコピー"
          >
            {boardUrlCopied ? <CheckIcon size={16} /> : <LinkIcon size={16} />}
            <span className="header-action-label">{boardUrlCopied ? 'コピー済み' : 'ボードのURLをコピー'}</span>
          </button>
        )}
        <button
          type="button"
          className="header-secondary-btn"
          onClick={onGoHome}
          aria-label="ホームに戻る"
          title="ホームに戻る"
        >
          <HomeIcon size={16} />
          <span className="header-action-label">ホーム</span>
        </button>
        <button
          type="button"
          className="header-secondary-btn"
          onClick={onReload}
          aria-label="ページを再読み込み"
          title="ページを再読み込み"
        >
          <RefreshIcon size={16} />
          <span className="header-action-label">更新</span>
        </button>
      </div>
    </header>
  )
}

export default AppHeader
