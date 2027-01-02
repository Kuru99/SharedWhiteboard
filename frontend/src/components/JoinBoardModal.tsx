import React, { useState } from 'react';
import {
  getApiHost,
  getStoredGuestIdentity,
  setGuestIdentity,
  withGuestIdentityLock,
} from '../utils/appSession';
import { Button, Input, LockIcon, Modal } from './ui';
import './JoinBoardModal.css';

interface JoinBoardModalProps {
  board: { id: string; title: string; visibility: string };
  guestId: string;
  onSuccess: (boardId: string, token: string, role: 'editor' | 'viewer') => void;
  onGuestIdUpdate?: (guestId: string) => void;
  onClose: () => void;
}

const JoinBoardModal: React.FC<JoinBoardModalProps> = ({
  board,
  guestId,
  onSuccess,
  onGuestIdUpdate,
  onClose,
}) => {
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleJoin = async () => {
    if (loading) return;
    if (!password.trim()) {
      setError('パスワードを入力してください。');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const apiHost = getApiHost();
      const result = await withGuestIdentityLock(async () => {
        const stored = getStoredGuestIdentity();
        const effectiveGuestId = stored.guestId || guestId;
        const payload: {
          board_id: string;
          password: string;
          guest_id: string;
          guest_token?: string;
        } = {
          board_id: board.id,
          password: password.trim(),
          guest_id: effectiveGuestId,
        };
        if (stored.guestToken) {
          payload.guest_token = stored.guestToken;
        }
        const res = await fetch(`${apiHost}/api/boards/join`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          return { ok: false as const, status: res.status };
        }
        const data = await res.json();
        setGuestIdentity(data.guest_id, data.guest_token);
        return { ok: true as const, data };
      });
      if (result.ok) {
        const { data } = result;
        if (typeof data.guest_id === 'string' && data.guest_id) {
          onGuestIdUpdate?.(data.guest_id);
        }
        onSuccess(board.id, data.access_token, data.role);
      } else if (result.status === 401) {
        setError('パスワードが違います。');
      } else if (result.status === 429) {
        setError('試行回数が上限に達しました。しばらくしてからもう一度お試しください。');
      } else {
        setError('入室に失敗しました。もう一度お試しください。');
      }
    } catch {
      setError('通信エラーが発生しました。接続状態を確認してもう一度お試しください。');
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
          <LockIcon size={20} />
          <span>プライベートボードに入室</span>
        </span>
      }
      footer={
        <div className="join-modal-actions">
          <Button variant="secondary" onClick={onClose}>
            キャンセル
          </Button>
          <Button variant="primary" onClick={handleJoin} disabled={loading}>
            {loading ? '確認中…' : '入室する'}
          </Button>
        </div>
      }
    >
      <p className="join-modal-board-name">「{board.title}」</p>
      <p className="join-modal-desc">
        このボードはプライベートです。共有されたパスワードを入力してください。
      </p>

      <div className="join-form">
        <Input
          id="board-password"
          label="パスワード"
          type="password"
          autoComplete="current-password"
          placeholder="パスワードを入力"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            if (error) setError('');
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              handleJoin();
            }
          }}
          disabled={loading}
          error={error || undefined}
          className="join-password-input"
          autoFocus
        />
      </div>

      <div className="password-hint">
        <span className="password-hint-title">パスワードの違い</span>
        <ul>
          <li>編集用パスワード：描画・編集ができます</li>
          <li>閲覧用パスワード：閲覧のみ（描画不可）</li>
        </ul>
      </div>
    </Modal>
  );
};

export default JoinBoardModal;
