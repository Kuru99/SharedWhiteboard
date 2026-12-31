import React, { useState } from 'react';
import { Button, Input, Modal } from './ui';
import './JoinBoardModal.css';

interface JoinBoardModalProps {
  board: { id: string; title: string; visibility: string };
  guestId: string;
  onSuccess: (boardId: string, token: string, role: 'editor' | 'viewer') => void;
  onClose: () => void;
}

const getApiHost = () => {
  const envHost = import.meta.env.VITE_API_BASE_URL;
  if (envHost && envHost !== '') return envHost;
  const protocol = window.location.protocol === 'https:' ? 'https:' : 'http:';
  return `${protocol}//${window.location.hostname}:8000`;
};

const JoinBoardModal: React.FC<JoinBoardModalProps> = ({ board, guestId, onSuccess, onClose }) => {
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleJoin = async () => {
    if (!password.trim()) {
      setError('パスワードを入力してください');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const apiHost = getApiHost();
      const res = await fetch(`${apiHost}/api/boards/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          board_id: board.id,
          password: password.trim(),
          guest_id: guestId,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        onSuccess(board.id, data.access_token, data.role);
      } else if (res.status === 401) {
        setError('パスワードが違います。');
      } else {
        setError('入室に失敗しました。もう一度お試しください。');
      }
    } catch (e) {
      setError('通信エラーが発生しました。');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={
        <span className="join-modal-title">
          <span aria-hidden="true">🔒</span>
          <span>プライベートボードに入室</span>
        </span>
      }
      footer={
        <div className="join-modal-actions">
          <Button variant="secondary" onClick={onClose}>
            キャンセル
          </Button>
          <Button variant="primary" onClick={handleJoin} disabled={loading}>
            {loading ? '確認中...' : '入室する'}
          </Button>
        </div>
      }
    >
      <p className="join-modal-board-name">「{board.title}」</p>
      <p className="join-modal-desc">
        このボードはプライベートです。
        <br />
        共有されたパスワードを入力してください。
      </p>

      <div className="join-form">
        <Input
          id="board-password"
          label="パスワード"
          type="password"
          placeholder="パスワードを入力..."
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && handleJoin()}
          error={error || undefined}
          className="join-password-input"
          autoFocus
        />
      </div>

      <div className="password-hint">
        <span>💡 ヒント</span>
        <ul>
          <li>編集用パスワード → 描画・編集ができます</li>
          <li>閲覧用パスワード → 見るだけ（描画不可）</li>
        </ul>
      </div>
    </Modal>
  );
};

export default JoinBoardModal;
