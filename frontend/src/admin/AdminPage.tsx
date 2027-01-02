import { useEffect, useState } from 'react'
import { Button, ClearIcon, LockIcon, Modal, UnlockIcon } from '../components/ui'
import './AdminPage.css'

type AdminBoard = {
  id: string
  title: string
  visibility: string
  createdAt: string
}

const getApiHost = () => {
  const envHost = import.meta.env.VITE_API_BASE_URL

  if (envHost && envHost !== '') {
    return envHost
  }

  const protocol =
    window.location.protocol === 'https:' ? 'https:' : 'http:'

  return `${protocol}//${window.location.hostname}:8000`
}

export default function AdminPage() {
  useEffect(() => {
    document.body.classList.add('admin-body')

    return () => {
      document.body.classList.remove('admin-body')
    }
  }, [])

  const [token, setToken] = useState('')
  const [boards, setBoards] = useState<AdminBoard[]>([])
  const [hasLoaded, setHasLoaded] = useState(false)
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [boardToDelete, setBoardToDelete] = useState<AdminBoard | null>(null)

  const apiHost = getApiHost()

  const loadBoards = async () => {
    if (loading) return
    if (!token.trim()) {
      setError('管理者トークンを入力してください。')
      return
    }

    setLoading(true)
    setError('')
    setMessage('')

    try {
      const response = await fetch(`${apiHost}/api/admin/boards`, {
        method: 'GET',
        headers: {
          'X-Admin-Token': token,
        },
      })

      if (!response.ok) {
        if (response.status === 401) {
          throw new Error('管理者トークンが正しくありません。')
        }

        throw new Error(`一覧の取得に失敗しました（${response.status}）。`)
      }

      const data: AdminBoard[] = await response.json()
      setBoards(data)
      setHasLoaded(true)
      setMessage(`${data.length} 件のボードを取得しました。`)
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : '一覧の取得中にエラーが発生しました。',
      )
    } finally {
      setLoading(false)
    }
  }

  const confirmDeleteBoard = async () => {
    if (!boardToDelete || loading) return
    const target = boardToDelete

    setLoading(true)
    setError('')
    setMessage('')

    try {
      const response = await fetch(`${apiHost}/api/admin/boards/delete`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Token': token,
        },
        body: JSON.stringify({
          boardId: target.id,
        }),
      })

      if (!response.ok) {
        if (response.status === 401) {
          throw new Error('管理者トークンが正しくありません。')
        }

        if (response.status === 404) {
          throw new Error('対象のボードが見つかりません。')
        }

        throw new Error(`削除に失敗しました（${response.status}）。`)
      }

      setBoards((current) =>
        current.filter((item) => item.id !== target.id),
      )
      setMessage(`「${target.title || '名称未設定'}」を削除しました。`)
      setBoardToDelete(null)
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : '削除中にエラーが発生しました。',
      )
      setBoardToDelete(null)
    } finally {
      setLoading(false)
    }
  }

  const trimmedSearch = search.trim()
  const filteredBoards = boards.filter((board) =>
    board.title.toLowerCase().includes(trimmedSearch.toLowerCase()),
  )

  return (
    <main className="admin-page">
      <header className="admin-header">
        <p className="admin-eyebrow">SHARE WHITEBOARD</p>
        <h1>管理者向けボード管理</h1>
        <p className="admin-description">
          ボード一覧を確認し、不要なボードを削除できます。
        </p>
      </header>

      <section className="admin-panel">
        <label htmlFor="admin-token">管理者トークン</label>

        <div className="admin-token-row">
          <input
            id="admin-token"
            type="password"
            autoComplete="off"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Enter') {
                event.preventDefault()
                loadBoards()
              }
            }}
            placeholder="管理者トークンを入力"
          />

          <button
            type="button"
            onClick={loadBoards}
            disabled={loading}
          >
            {loading ? '処理中…' : '一覧を取得'}
          </button>
        </div>

        <p className="admin-hint">
          トークンはこの画面のメモリ上だけで扱い、ブラウザには保存しません。
        </p>

        {error && (
          <p className="admin-error" role="alert" aria-live="assertive">
            <span className="admin-feedback-prefix">エラー：</span>
            <span>{error}</span>
          </p>
        )}
        {message && (
          <p className="admin-message" role="status" aria-live="polite">
            <span className="admin-feedback-prefix">完了：</span>
            <span>{message}</span>
          </p>
        )}
      </section>

      <section className="admin-panel">
        <div className="admin-list-heading">
          <h2>ボード一覧</h2>
          <span>
            {hasLoaded && trimmedSearch
              ? `${filteredBoards.length} / ${boards.length} 件`
              : `${filteredBoards.length} 件`}
          </span>
        </div>

        <label htmlFor="board-search">ボード名で検索</label>
        <input
          id="board-search"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="ボード名を入力"
        />

        {!hasLoaded ? (
          <p className="admin-empty">
            ボード一覧を取得すると、ここに表示されます。
          </p>
        ) : boards.length === 0 ? (
          <p className="admin-empty">登録されているボードはありません。</p>
        ) : filteredBoards.length === 0 ? (
          <p className="admin-empty">
            「{trimmedSearch}」に一致するボードがありません。
          </p>
        ) : (
          <ul className="admin-board-list">
            {filteredBoards.map((board) => {
              const isPrivate = board.visibility === 'private'
              return (
                <li className="admin-board-item" key={board.id}>
                  <div className="admin-board-info">
                    <h3>{board.title || '名称未設定'}</h3>

                    <div className="admin-board-meta">
                      <span
                        className={
                          isPrivate
                            ? 'admin-visibility private'
                            : 'admin-visibility public'
                        }
                      >
                        {isPrivate ? <LockIcon size={14} /> : <UnlockIcon size={14} />}
                        <span>{isPrivate ? '非公開' : '公開'}</span>
                      </span>

                      <span>
                        作成日時：
                        {Number.isNaN(Date.parse(board.createdAt))
                          ? '不明'
                          : new Date(board.createdAt).toLocaleString('ja-JP')}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    className="admin-delete-button"
                    onClick={() => setBoardToDelete(board)}
                    disabled={loading}
                    aria-label={`「${board.title || '名称未設定'}」を削除`}
                  >
                    <ClearIcon size={16} />
                    <span>削除</span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <Modal
        open={boardToDelete !== null}
        onClose={() => {
          if (!loading) setBoardToDelete(null)
        }}
        size="sm"
        title="ボードの削除確認"
        footer={
          <div className="admin-confirm-actions">
            <Button
              variant="secondary"
              onClick={() => setBoardToDelete(null)}
              disabled={loading}
            >
              キャンセル
            </Button>
            <Button
              variant="danger"
              onClick={confirmDeleteBoard}
              disabled={loading}
            >
              {loading ? '削除中…' : '削除する'}
            </Button>
          </div>
        }
      >
        <p className="admin-confirm-text">
          「<strong>{boardToDelete?.title || '名称未設定'}</strong>」を削除します。
        </p>
        <p className="admin-confirm-warning">
          この操作は取り消せません。本当に削除しますか？
        </p>
      </Modal>
    </main>
  )
}