import React, { useState } from 'react';
import { Button, Input, Modal } from './ui';
import './InviteModal.css';

interface InviteModalProps {
  boardId: string;
  accessToken: string;
  onClose: () => void;
}

const getApiHost = () => {
  const envHost = import.meta.env.VITE_API_BASE_URL;
  if (envHost && envHost !== '') return envHost;
  const protocol = window.location.protocol === 'https:' ? 'https:' : 'http:';
  return `${protocol}//${window.location.hostname}:8000`;
};

const InviteModal: React.FC<InviteModalProps> = ({ boardId, accessToken, onClose }) => {
  const [editorLink, setEditorLink] = useState('');
  const [viewerLink, setViewerLink] = useState('');
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const generateInvite = async (role: 'editor' | 'viewer') => {
    setLoading(true);
    try {
      const apiHost = getApiHost();
      const res = await fetch(`${apiHost}/api/boards/invite/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          board_id: boardId,
          role,
          access_token: accessToken,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const url = `${window.location.origin}${window.location.pathname}?invite=${data.invite_token}`;
        if (role === 'editor') setEditorLink(url);
        else setViewerLink(url);
      } else {
        alert('招待リンクの生成に失敗しました。');
      }
    } catch (e) {
      alert('通信エラーが発生しました。');
    } finally {
      setLoading(false);
    }
  };

  const copyLink = (text: string, key: string) => {
    navigator.clipboard.writeText(text).catch(() => {
      const el = document.createElement('textarea');
      el.value = text;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
    });
    setCopied(key);
    setTimeout(() => setCopied(null), 2000);
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={
        <span className="invite-modal-title">
          <span aria-hidden="true">🔗</span>
          <span>招待リンクを共有</span>
        </span>
      }
      footer={
        <Button variant="secondary" className="invite-done-btn" onClick={onClose}>
          閉じる
        </Button>
      }
    >
      <p className="invite-desc">
        招待リンクを生成して相手に送ることで、プライベートボードに参加させることができます。
      </p>

      {/* 編集者招待 */}
      <section className="invite-section invite-section--editor">
        <div className="invite-role-header">
          <span className="invite-role-badge invite-role-badge--editor">✏️ 編集者招待</span>
          <small>描画・編集ができます</small>
        </div>
        {editorLink ? (
          <div className="invite-link-row">
            <Input
              type="text"
              readOnly
              value={editorLink}
              className="invite-link-input"
              aria-label="編集者用招待リンク"
            />
            <Button
              variant={copied === 'editor' ? 'secondary' : 'primary'}
              size="sm"
              className={`copy-link-btn ${copied === 'editor' ? 'copied' : ''}`}
              onClick={() => copyLink(editorLink, 'editor')}
            >
              {copied === 'editor' ? '✓ コピー済み' : 'コピー'}
            </Button>
          </div>
        ) : (
          <Button
            variant="ghost"
            className="generate-btn editor-btn"
            onClick={() => generateInvite('editor')}
            disabled={loading}
          >
            ✏️ 編集者用リンクを生成
          </Button>
        )}
      </section>

      {/* 閲覧者招待 */}
      <section className="invite-section invite-section--viewer">
        <div className="invite-role-header">
          <span className="invite-role-badge invite-role-badge--viewer">👁 閲覧者招待</span>
          <small>閲覧のみ（描画不可）</small>
        </div>
        {viewerLink ? (
          <div className="invite-link-row">
            <Input
              type="text"
              readOnly
              value={viewerLink}
              className="invite-link-input"
              aria-label="閲覧者用招待リンク"
            />
            <Button
              variant={copied === 'viewer' ? 'secondary' : 'primary'}
              size="sm"
              className={`copy-link-btn ${copied === 'viewer' ? 'copied' : ''}`}
              onClick={() => copyLink(viewerLink, 'viewer')}
            >
              {copied === 'viewer' ? '✓ コピー済み' : 'コピー'}
            </Button>
          </div>
        ) : (
          <Button
            variant="ghost"
            className="generate-btn viewer-btn"
            onClick={() => generateInvite('viewer')}
            disabled={loading}
          >
            👁 閲覧者用リンクを生成
          </Button>
        )}
      </section>

      <p className="invite-note">
        ⚠️ リンクを知っている人は誰でも参加できます。信頼できる相手にのみ共有してください。
      </p>
    </Modal>
  );
};

export default InviteModal;
