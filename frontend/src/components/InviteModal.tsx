import React, { useEffect, useRef, useState } from 'react';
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

const InviteModal: React.FC<InviteModalProps> = ({ boardId, accessToken, onClose }) => {
  const [editorLink, setEditorLink] = useState('');
  const [viewerLink, setViewerLink] = useState('');
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState<'editor' | 'viewer' | null>(null);
  const [copyingRole, setCopyingRole] = useState<'editor' | 'viewer' | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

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

  const copyLink = async (text: string, key: 'editor' | 'viewer') => {
    if (copyingRole !== null) return;
    setCopyingRole(key);
    setCopyError(null);
    const roleLabel = key === 'editor' ? '編集者用招待リンク' : '閲覧者用招待リンク';

    try {
      const succeeded = await copyTextToClipboard(text);
      if (succeeded) {
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current);
        }
        setCopied(key);
        copiedTimerRef.current = window.setTimeout(() => {
          setCopied(null);
          copiedTimerRef.current = null;
        }, 2000);
      } else {
        setCopied((current) => (current === key ? null : current));
        setCopyError(`${roleLabel}をコピーできませんでした。手動でコピーしてください。`);
      }
    } finally {
      setCopyingRole(null);
    }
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

      {copyError && (
        <p className="invite-feedback invite-feedback--error" role="alert" aria-live="assertive">
          <span className="invite-feedback-prefix">エラー：</span>
          <span>{copyError}</span>
        </p>
      )}
      {!copyError && copied && (
        <p className="invite-feedback invite-feedback--success" role="status" aria-live="polite">
          <span className="invite-feedback-prefix">完了：</span>
          <span>{copied === 'editor' ? '編集者用招待リンク' : '閲覧者用招待リンク'}をコピーしました。</span>
        </p>
      )}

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
              disabled={copyingRole !== null}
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
              disabled={copyingRole !== null}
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
