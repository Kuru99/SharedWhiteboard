import { useState, useEffect, useCallback, useRef } from 'react'
import Whiteboard from './components/Whiteboard'
import BoardSelector from './components/BoardSelector'
import JoinBoardModal from './components/JoinBoardModal'
import InviteModal from './components/InviteModal'
import AppHeader from './components/AppHeader'
import WelcomeScreen from './components/WelcomeScreen'
import AdminPage from './admin/AdminPage'
import { CloseIcon } from './components/ui'
import type { ConnectionStatus } from './types/whiteboard'
import {
  type BoardVisibility,
  getOrCreateGuestId,
  getStoredGuestIdentity,
  setGuestIdentity,
  withGuestIdentityLock,
  getAccessToken,
  setAccessToken,
  getBoardAuthHeaders,
  getApiHost,
  joinPublicBoard,
} from './utils/appSession'
import './App.css'

interface AppNotification {
  type: 'success' | 'error'
  message: string
}

function WhiteboardApp() {
  const [guestId, setGuestId] = useState(() => getOrCreateGuestId())
  const [selectedBoardId, setSelectedBoardId] = useState(() => {
    let isReload = false
    if (window.performance) {
      const navEntries = window.performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
      if (navEntries.length > 0) {
        isReload = navEntries[0].type === 'reload'
      } else if (window.performance.navigation) {
        isReload = window.performance.navigation.type === 1
      }
    }
    if (isReload) {
      return sessionStorage.getItem('sharedwhiteboard_session_board') || ''
    } else {
      sessionStorage.removeItem('sharedwhiteboard_session_board')
      return ''
    }
  })
  const [restoredBoardReady, setRestoredBoardReady] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [selectedBoardTitle, setSelectedBoardTitle] = useState('')

  // 招待URLの処理
  const [pendingInviteToken, setPendingInviteToken] = useState<string | null>(null)
  const [joinModalBoard, setJoinModalBoard] = useState<{ id: string; title: string; visibility: BoardVisibility } | null>(null)
  const [inviteModalBoardId, setInviteModalBoardId] = useState<string | null>(null)
  const [selectedBoardVisibility, setSelectedBoardVisibility] = useState<BoardVisibility | null>(null)

  // 現在のボードのロール・接続状態
  const [currentRole, setCurrentRole] = useState<'editor' | 'viewer' | null>(null)
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus | null>(null)
  const [openCreateFormRequest, setOpenCreateFormRequest] = useState(0)
  const [notification, setNotification] = useState<AppNotification | null>(null)
  const sidebarRef = useRef<HTMLElement>(null)
  const prevSidebarOpenRef = useRef(sidebarOpen)

  useEffect(() => {
    const sidebar = sidebarRef.current
    if (!sidebar) return

    const wasOpen = prevSidebarOpenRef.current
    prevSidebarOpenRef.current = sidebarOpen

    if (sidebarOpen) {
      sidebar.removeAttribute('inert')
      if (!wasOpen) {
        const frameId = window.requestAnimationFrame(() => {
          const firstFocusable = sidebar.querySelector<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          )
          if (!sidebar.contains(document.activeElement)) {
            firstFocusable?.focus({ preventScroll: true })
          }
        })
        return () => window.cancelAnimationFrame(frameId)
      }
      return
    }

    const hadFocusInSidebar = sidebar.contains(document.activeElement)
    sidebar.setAttribute('inert', '')
    if (wasOpen && hadFocusInSidebar) {
      document.querySelector<HTMLButtonElement>('.sidebar-toggle')?.focus()
    }
  }, [sidebarOpen])

  useEffect(() => {
    if (selectedBoardId) {
      sessionStorage.setItem('sharedwhiteboard_session_board', selectedBoardId)
    } else {
      sessionStorage.removeItem('sharedwhiteboard_session_board')
    }
  }, [selectedBoardId])

  useEffect(() => {
    const boardId = selectedBoardId
    if (!boardId) {
      setRestoredBoardReady(true)
      return
    }

    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(
          `${getApiHost()}/api/boards/info?boardId=${encodeURIComponent(boardId)}`,
          { headers: getBoardAuthHeaders(boardId) },
        )
        if (res.status === 401) {
          if (cancelled) return
          setJoinModalBoard({ id: boardId, title: 'プライベートボード', visibility: 'private' })
          setSelectedBoardId('')
          setRestoredBoardReady(true)
          return
        }
        if (!res.ok) {
          throw new Error(`Failed to restore board session: ${res.status}`)
        }
        const board = await res.json()
        const visibility: BoardVisibility = board.visibility === 'private' ? 'private' : 'public'
        if (visibility === 'public') {
          const session = await joinPublicBoard(boardId, guestId)
          if (cancelled) return
          setGuestId(session.guestId)
          setAccessToken(boardId, session.accessToken)
          setCurrentRole(session.role)
        } else if (!getAccessToken(boardId)) {
          if (cancelled) return
          setJoinModalBoard({ id: board.id, title: board.title, visibility })
          setSelectedBoardId('')
        }
        if (!cancelled) {
          setSelectedBoardTitle(board.title || '')
          setSelectedBoardVisibility(visibility)
          setRestoredBoardReady(true)
        }
      } catch (e) {
        if (!cancelled) {
          console.error('Failed to restore board session:', e)
          setSelectedBoardId('')
          setRestoredBoardReady(true)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [])

  // URL の ?invite=TOKEN を処理
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const invite = params.get('invite')
    if (invite) {
      setPendingInviteToken(invite)
      // URLからパラメータを除去
      const newUrl = window.location.pathname
      window.history.replaceState({}, '', newUrl)
    }
  }, [])

  // 招待トークンを自動処理
  useEffect(() => {
    if (!pendingInviteToken) return
    ;(async () => {
      try {
        const apiHost = getApiHost()
        const result = await withGuestIdentityLock(async () => {
          const stored = getStoredGuestIdentity()
          const effectiveGuestId = stored.guestId || guestId
          const payload: { invite_token: string; guest_id: string; guest_token?: string } = {
            invite_token: pendingInviteToken,
            guest_id: effectiveGuestId,
          }
          if (stored.guestToken) {
            payload.guest_token = stored.guestToken
          }
          const res = await fetch(`${apiHost}/api/boards/invite/use`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
          if (!res.ok) {
            return { ok: false as const }
          }
          const data = await res.json()
          setGuestIdentity(data.guest_id, data.guest_token)
          return { ok: true as const, data }
        })
        if (result.ok) {
          const { data } = result
          if (typeof data.guest_id === 'string' && data.guest_id) {
            setGuestId(data.guest_id)
          }
          setAccessToken(data.board.id, data.access_token)
          setCurrentRole(data.role)
          setConnectionStatus(null)
          setSelectedBoardId(data.board.id)
          setSelectedBoardTitle(data.board.title || '')
          setSelectedBoardVisibility(data.board.visibility === 'private' ? 'private' : 'public')
          setSidebarOpen(false)
          setNotification({
            type: 'success',
            message: `「${data.board.title}」に${data.role === 'editor' ? '編集者' : '閲覧者'}として参加しました！`,
          })
        } else {
          setNotification({
            type: 'error',
            message: '招待リンクが無効または期限切れです。',
          })
        }
      } catch (e) {
        console.error('Invite use error:', e)
        setNotification({
          type: 'error',
          message: '招待リンクの処理中に通信エラーが発生しました。もう一度お試しください。',
        })
      } finally {
        setPendingInviteToken(null)
      }
    })()
  }, [pendingInviteToken, guestId])

  const handleBoardSelect = useCallback(async (boardId: string, visibility?: BoardVisibility, title?: string) => {
    // プライベートボードかつトークンなし → 入室モーダルを表示
    if (visibility === 'private' && !getAccessToken(boardId)) {
      if (title) {
        setJoinModalBoard({ id: boardId, title, visibility: 'private' })
        return
      }
      try {
        const apiHost = getApiHost()
        const res = await fetch(
          `${apiHost}/api/boards/info?boardId=${encodeURIComponent(boardId)}`,
          { headers: getBoardAuthHeaders(boardId) },
        )
        if (res.ok) {
          const board = await res.json()
          setJoinModalBoard({
            id: board.id,
            title: board.title,
            visibility: board.visibility === 'private' ? 'private' : 'public',
          })
        } else if (res.status === 401) {
          setJoinModalBoard({ id: boardId, title: 'プライベートボード', visibility: 'private' })
        }
      } catch (e) {
        console.error('Failed to fetch board info:', e)
      }
      return
    }
    if (visibility === 'public') {
      try {
        const session = await joinPublicBoard(boardId, guestId)
        setGuestId(session.guestId)
        setAccessToken(boardId, session.accessToken)
        setCurrentRole(session.role)
      } catch (e) {
        console.error('Failed to join public board:', e)
        setNotification({
          type: 'error',
          message: 'ボードへの接続準備に失敗しました。もう一度お試しください。',
        })
        return
      }
    }
    if (boardId !== selectedBoardId) {
      setConnectionStatus(null)
    }
    setSelectedBoardId(boardId)
    setSelectedBoardTitle(title || '')
    if (visibility) {
      setSelectedBoardVisibility(visibility)
    } else {
      setSelectedBoardVisibility(null)
    }
    setSidebarOpen(false)
  }, [selectedBoardId, guestId])

  useEffect(() => {
    const boardId = new URLSearchParams(window.location.search).get('boardId')
    if (!boardId) return

    ;(async () => {
      try {
        const apiHost = getApiHost()
        const res = await fetch(
          `${apiHost}/api/boards/info?boardId=${encodeURIComponent(boardId)}`,
          { headers: getBoardAuthHeaders(boardId) },
        )
        if (res.status === 401) {
          setJoinModalBoard({ id: boardId, title: 'プライベートボード', visibility: 'private' })
          return
        }
        if (!res.ok) {
          console.error('Failed to load board from URL:', res.status)
          return
        }
        const board = await res.json()
        await handleBoardSelect(
          board.id,
          board.visibility === 'private' ? 'private' : 'public',
          board.title,
        )
      } catch (e) {
        console.error('Failed to load board from URL:', e)
      }
    })()
  }, [handleBoardSelect])

  const handleJoinSuccess = useCallback((boardId: string, token: string, role: 'editor' | 'viewer') => {
    setAccessToken(boardId, token)
    setCurrentRole(role)
    setJoinModalBoard(null)
    setConnectionStatus(null)
    setSelectedBoardId(boardId)
    setSelectedBoardTitle(joinModalBoard?.title || '')
    setSelectedBoardVisibility('private')
    setSidebarOpen(false)
  }, [joinModalBoard])

  useEffect(() => {
    if (!selectedBoardId || selectedBoardVisibility) return
    ;(async () => {
      try {
        const apiHost = getApiHost()
        const res = await fetch(
          `${apiHost}/api/boards/info?boardId=${encodeURIComponent(selectedBoardId)}`,
          { headers: getBoardAuthHeaders(selectedBoardId) },
        )
        if (!res.ok) return
        const board = await res.json()
        setSelectedBoardTitle(board.title || '')
        setSelectedBoardVisibility(board.visibility === 'private' ? 'private' : 'public')
      } catch (e) {
        console.error('Failed to fetch selected board visibility:', e)
      }
    })()
  }, [selectedBoardId, selectedBoardVisibility])

  const handleRoleUpdate = useCallback((role: 'editor' | 'viewer') => {
    setCurrentRole(role)
  }, [])

  return (
    <div className="app-container">
      <AppHeader
        sidebarOpen={sidebarOpen}
        selectedBoardId={selectedBoardId}
        selectedBoardTitle={selectedBoardTitle}
        selectedBoardVisibility={selectedBoardVisibility}
        currentRole={currentRole}
        connectionStatus={selectedBoardId && restoredBoardReady ? connectionStatus : null}
        onToggleSidebar={() => setSidebarOpen((open) => !open)}
        onOpenInviteModal={setInviteModalBoardId}
        onGoHome={() => {
          setSelectedBoardId('')
          setSelectedBoardTitle('')
          setSelectedBoardVisibility(null)
          setConnectionStatus(null)
        }}
        onReload={() => window.location.reload()}
      />
      <div className="main-content">
        <aside
          ref={sidebarRef}
          className={`sidebar ${sidebarOpen ? 'open' : 'closed'}`}
          aria-hidden={!sidebarOpen}
        >
          <BoardSelector
            selectedBoardId={selectedBoardId}
            guestId={guestId}
            openCreateFormRequest={openCreateFormRequest}
            onBoardSelect={handleBoardSelect}
            onAccessTokenSet={setAccessToken}
            onRoleUpdate={handleRoleUpdate}
            onGuestIdUpdate={setGuestId}
          />
        </aside>
        {sidebarOpen && (
          <div
            className="sidebar-backdrop"
            onClick={() => {
              setSidebarOpen(false)
              document.querySelector<HTMLButtonElement>('.sidebar-toggle')?.focus()
            }}
          />
        )}
        <main>
          {selectedBoardId && restoredBoardReady ? (
            <Whiteboard
              boardId={selectedBoardId}
              accessToken={getAccessToken(selectedBoardId)}
              guestId={guestId}
              onRoleUpdate={handleRoleUpdate}
              onConnectionStatusChange={setConnectionStatus}
            />
          ) : (
            <WelcomeScreen
              onCreateBoard={() => {
                setOpenCreateFormRequest((count) => count + 1)
                setSidebarOpen(true)
              }}
              onOpenBoardList={() => setSidebarOpen(true)}
            />
          )}
        </main>
      </div>

      {/* パスワード入室モーダル */}
      {joinModalBoard && (
        <JoinBoardModal
          board={joinModalBoard}
          guestId={guestId}
          onSuccess={handleJoinSuccess}
          onGuestIdUpdate={setGuestId}
          onClose={() => setJoinModalBoard(null)}
        />
      )}

      {/* 招待リンクモーダル */}
      {inviteModalBoardId && (
        <InviteModal
          boardId={inviteModalBoardId}
          accessToken={getAccessToken(inviteModalBoardId)}
          onClose={() => setInviteModalBoardId(null)}
        />
      )}

      {/* アプリ通知 */}
      {notification && (
        <div
          className={`app-notification app-notification--${notification.type}`}
          role={notification.type === 'error' ? 'alert' : 'status'}
          aria-live={notification.type === 'error' ? 'assertive' : 'polite'}
        >
          <span className="app-notification__body">
            <span className="app-notification__prefix">
              {notification.type === 'error' ? 'エラー：' : '完了：'}
            </span>
            <span>{notification.message}</span>
          </span>
          <button
            type="button"
            className="app-notification__close"
            onClick={() => setNotification(null)}
            aria-label="通知を閉じる"
          >
            <CloseIcon size={16} />
          </button>
        </div>
      )}
    </div>
  )
}

function App() {
  if (new URLSearchParams(window.location.search).has('admin')) {
    return <AdminPage />
  }

  return <WhiteboardApp />
}

export default App
