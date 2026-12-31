import React, { useState, useEffect } from 'react';
import '../styles/BoardSelector.css';

interface Board {
  id: string;
  title: string;
  visibility: 'public' | 'private';
  created_at?: string;
  updated_at?: string | null;
}

interface BoardSelectorProps {
  selectedBoardId: string;
  guestId: string;
  onBoardSelect: (boardId: string, visibility?: 'public' | 'private', title?: string) => void;
  onAccessTokenSet: (boardId: string, token: string) => void;
  onRoleUpdate: (role: 'editor' | 'viewer') => void;
}

const getOwnerTokenKey = (boardId: string) =>
  `sharedwhiteboard_owner_token_${boardId}`;

const getOwnerToken = (boardId: string): string =>
  localStorage.getItem(getOwnerTokenKey(boardId)) || '';

const formatUpdatedAt = (value: unknown): string => {
  if (typeof value !== 'string' || value.trim() === '') return '更新日時不明';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '更新日時不明';

  return new Intl.DateTimeFormat('ja-JP', {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
};

const copyTextToClipboard = async (text: string): Promise<boolean> => {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Clipboard API が失敗した場合は execCommand フォールバックを試す
    }
  }

  let textarea: HTMLTextAreaElement | null = null;
  try {
    textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    if (typeof document.execCommand !== 'function') return false;
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    if (textarea && textarea.parentNode) {
      textarea.parentNode.removeChild(textarea);
    }
  }
};

const BoardSelector: React.FC<BoardSelectorProps> = ({
  selectedBoardId,
  guestId,
  onBoardSelect,
  onAccessTokenSet,
  onRoleUpdate,
}) => {
  const [boards, setBoards] = useState<Board[]>([]);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newBoardTitle, setNewBoardTitle] = useState('');
  const [newBoardVisibility, setNewBoardVisibility] = useState<'public' | 'private'>('public');
  const [loading, setLoading] = useState(false);
  const [isCopyingPassword, setIsCopyingPassword] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  // 作成直後のパスワード表示
  const [createdBoardInfo, setCreatedBoardInfo] = useState<{
    title: string;
    edit_password: string;
    view_password: string;
    board_id: string;
  } | null>(null);

  useEffect(() => {
    fetchBoards();
  }, []);

  const getApiHost = () => {
    const envHost = import.meta.env.VITE_API_BASE_URL;
    if (envHost && envHost !== '') return envHost;
    const protocol = window.location.protocol === 'https:' ? 'https:' : 'http:';
    return `${protocol}//${window.location.hostname}:8000`;
  };

  const fetchBoards = async () => {
    try {
      const apiHost = getApiHost();
      // 自分のプライベートボードも取得するためownerIdを付与
      const response = await fetch(`${apiHost}/api/boards?ownerId=${encodeURIComponent(guestId)}`);
      const data = await response.json();
      setBoards(data || []);
    } catch (error) {
      console.error('Failed to fetch boards:', error);
    }
  };

  const handleCreateBoard = async () => {
    if (!newBoardTitle.trim()) {
      setFeedback({ type: 'error', message: 'ボード名を入力してください。' });
      return;
    }

    setLoading(true);
    setFeedback(null);
    try {
      const apiHost = getApiHost();
      const response = await fetch(`${apiHost}/api/boards/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: newBoardTitle,
          visibility: newBoardVisibility,
          owner_id: guestId,
        }),
      });

      if (response.ok) {
        const data = await response.json();
        if (typeof data.owner_token === 'string' && data.owner_token) {
          localStorage.setItem(
            getOwnerTokenKey(data.board.id),
            data.owner_token
          );
        }
        const newBoard: Board = {
          ...data.board,
          visibility: data.board.visibility || 'public',
        };
        setBoards((currentBoards) => [...currentBoards, newBoard]);
        setNewBoardTitle('');
        setShowCreateForm(false);

        if (data.board.visibility === 'private') {
          // プライベートの場合はパスワードを表示してアクセストークンを保存
          if (data.access_token) {
            onAccessTokenSet(data.board.id, data.access_token);
            onRoleUpdate('editor');
          }
          setCreatedBoardInfo({
            title: data.board.title,
            edit_password: data.board.edit_password,
            view_password: data.board.view_password,
            board_id: data.board.id,
          });
        } else {
          onBoardSelect(newBoard.id, newBoard.visibility, newBoard.title);
        }
      } else {
        const errorText = await response.text();
        console.error('Create board failed:', response.status, errorText);
        setFeedback({
          type: 'error',
          message: 'ボードを作成できませんでした。時間をおいてもう一度お試しください。',
        });
      }
    } catch (error) {
      console.error('Failed to create board:', error);
      setFeedback({
        type: 'error',
        message: '通信エラーが発生しました。接続状態を確認してもう一度お試しください。',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteBoard = async (boardId: string, boardTitle: string) => {
    if (!confirm(`「${boardTitle}」を削除します。この操作は取り消せません。よろしいですか？`)) return;

    setFeedback(null);
    try {
      const apiHost = getApiHost();
      const response = await fetch(`${apiHost}/api/boards/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          boardId,
          owner_token: getOwnerToken(boardId),
        }),
      });

      if (response.ok) {
        const remainingBoards = boards.filter((board) => board.id !== boardId);
        setBoards(remainingBoards);

        if (selectedBoardId === boardId) {
          const nextBoard = remainingBoards[0];
          if (nextBoard) {
            onBoardSelect(nextBoard.id, nextBoard.visibility, nextBoard.title);
          } else {
            onBoardSelect('');
          }
        }
        setFeedback({
          type: 'success',
          message: `「${boardTitle}」を削除しました。`,
        });
      } else {
        const errorText = await response.text();
        console.error('Delete board failed:', response.status, errorText);
        if (response.status === 401 || response.status === 403) {
          setFeedback({
            type: 'error',
            message: 'このボードを削除する権限がありません。作成者のみ削除できます。',
          });
        } else {
          setFeedback({
            type: 'error',
            message: 'ボードを削除できませんでした。時間をおいてもう一度お試しください。',
          });
        }
      }
    } catch (error) {
      console.error('Failed to delete board:', error);
      setFeedback({
        type: 'error',
        message: '通信エラーが発生しました。接続状態を確認してもう一度お試しください。',
      });
    }
  };

  const copyToClipboard = async (text: string, label: '編集用パスワード' | '閲覧用パスワード') => {
    if (isCopyingPassword) return;
    setIsCopyingPassword(true);
    try {
      const succeeded = await copyTextToClipboard(text);
      if (succeeded) {
        setFeedback({
          type: 'success',
          message: `${label}をコピーしました。`,
        });
      } else {
        setFeedback({
          type: 'error',
          message: `${label}をコピーできませんでした。手動でコピーしてください。`,
        });
      }
    } finally {
      setIsCopyingPassword(false);
    }
  };

  return (
    <div className="board-selector">
      <div className="board-selector-header">
        <h2>ホワイトボード</h2>
        <button
          className="btn-new-board"
          onClick={() => {
            setShowCreateForm(!showCreateForm);
            setCreatedBoardInfo(null);
            setFeedback(null);
          }}
        >
          ＋ 新規作成
        </button>
      </div>

      {feedback && (
        <div
          className={`board-feedback board-feedback--${feedback.type}`}
          role={feedback.type === 'error' ? 'alert' : 'status'}
          aria-live={feedback.type === 'error' ? 'assertive' : 'polite'}
        >
          <span className="board-feedback-prefix">
            {feedback.type === 'error' ? 'エラー：' : '完了：'}
          </span>
          <span className="board-feedback-message">{feedback.message}</span>
        </div>
      )}

      {/* 作成完了後のパスワード表示 */}
      {createdBoardInfo && (
        <div className="password-reveal" role="status" aria-live="polite">
          <div className="password-reveal-header">
            <p className="password-reveal-title">🔒 プライベートボードを作成しました</p>
            <p className="password-reveal-subtitle">このパスワードは今後ここには表示されません。必ず控えてください。</p>
          </div>
          <div className="password-item password-item--editor">
            <span className="password-label password-label--editor">✏️ 編集用パスワード</span>
            <code className="password-value">{createdBoardInfo.edit_password}</code>
            <button
              type="button"
              className="copy-btn"
              onClick={() => copyToClipboard(createdBoardInfo.edit_password, '編集用パスワード')}
              disabled={isCopyingPassword}
            >
              コピー
            </button>
          </div>
          <div className="password-item password-item--viewer">
            <span className="password-label password-label--viewer">👁 閲覧用パスワード</span>
            <code className="password-value">{createdBoardInfo.view_password}</code>
            <button
              type="button"
              className="copy-btn"
              onClick={() => copyToClipboard(createdBoardInfo.view_password, '閲覧用パスワード')}
              disabled={isCopyingPassword}
            >
              コピー
            </button>
          </div>
          <button
            type="button"
            className="btn-go-board"
            onClick={() => {
              onBoardSelect(createdBoardInfo.board_id, 'private', createdBoardInfo.title);
              setCreatedBoardInfo(null);
            }}
          >
            ボードを開く →
          </button>
        </div>
      )}

      {showCreateForm && (
        <div className="create-board-form">
          <h3 className="create-board-form-title">新しいボードを作成</h3>
          <div className="create-board-field">
            <label className="create-board-label" htmlFor="new-board-title">ボード名</label>
            <input
              id="new-board-title"
              type="text"
              placeholder="ボード名を入力..."
              value={newBoardTitle}
              onChange={(e) => setNewBoardTitle(e.target.value)}
              onKeyPress={(e) => e.key === 'Enter' && handleCreateBoard()}
            />
          </div>
          <div className="create-board-field">
            <span className="create-board-label">公開範囲</span>
            <div className="visibility-toggle" role="group" aria-label="公開範囲">
              <button
                className={`vis-btn ${newBoardVisibility === 'public' ? 'active' : ''}`}
                onClick={() => setNewBoardVisibility('public')}
                type="button"
                aria-pressed={newBoardVisibility === 'public'}
              >
                パブリック
              </button>
              <button
                className={`vis-btn ${newBoardVisibility === 'private' ? 'active' : ''}`}
                onClick={() => setNewBoardVisibility('private')}
                type="button"
                aria-pressed={newBoardVisibility === 'private'}
              >
                プライベート
              </button>
            </div>
            {newBoardVisibility === 'private' ? (
              <p className="private-note">
                パスワードが自動生成されます。作成後に表示されます。
              </p>
            ) : (
              <p className="visibility-note">
                URLを知っている人は誰でも閲覧・描画できます。
              </p>
            )}
          </div>
          <div className="form-actions">
            <button type="button" onClick={handleCreateBoard} disabled={loading}>
              {loading ? '作成中...' : '作成'}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowCreateForm(false);
                setFeedback(null);
              }}
            >
              キャンセル
            </button>
          </div>
        </div>
      )}

      <ul className="board-list" aria-label="ボード一覧">
        {boards.length === 0 ? (
          <li className="no-boards">ボードがありません</li>
        ) : (
          boards.map((board) => (
            <li
              key={board.id}
              className={`board-item ${selectedBoardId === board.id ? 'active' : ''}`}
            >
              <button
                type="button"
                className="board-select-button"
                onClick={() => onBoardSelect(board.id, board.visibility, board.title)}
                aria-pressed={selectedBoardId === board.id}
                aria-label={`${board.title}（${board.visibility === 'private' ? '非公開' : '公開'}）`}
              >
                <span className="board-visibility-icon" aria-hidden="true">
                  {board.visibility === 'private' ? '🔒' : '🌐'}
                </span>
                <span className="board-details">
                  <span className="board-title">{board.title}</span>
                  <span className="board-meta">
                    <span className="board-visibility-label">
                      {board.visibility === 'private' ? '非公開' : '公開'}
                    </span>
                    <span className="board-updated-at">最終更新：{formatUpdatedAt(board.updated_at)}</span>
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="btn-delete"
                onClick={(e) => {
                  e.stopPropagation();
                  handleDeleteBoard(board.id, board.title);
                }}
                aria-label={`「${board.title}」を削除`}
                title="削除"
              >
                ✕
              </button>
            </li>
          ))
        )}
      </ul>
    </div>
  );
};

export default BoardSelector;
