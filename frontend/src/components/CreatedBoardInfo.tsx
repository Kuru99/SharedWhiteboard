import React from 'react';
import type { CreatedBoardInfoData } from '../hooks/useBoardSelector';

export interface CreatedBoardInfoProps {
  info: CreatedBoardInfoData;
  isCopyingPassword: boolean;
  onCopyPassword: (text: string, label: '編集用パスワード' | '閲覧用パスワード') => void;
  onOpenBoard: () => void;
}

const CreatedBoardInfo: React.FC<CreatedBoardInfoProps> = ({
  info,
  isCopyingPassword,
  onCopyPassword,
  onOpenBoard,
}) => {
  return (
    <div className="password-reveal" role="status" aria-live="polite">
      <div className="password-reveal-header">
        <p className="password-reveal-title">🔒 プライベートボードを作成しました</p>
        <p className="password-reveal-subtitle">このパスワードは今後ここには表示されません。必ず控えてください。</p>
      </div>
      <div className="password-item password-item--editor">
        <span className="password-label password-label--editor">✏️ 編集用パスワード</span>
        <code className="password-value">{info.edit_password}</code>
        <button
          type="button"
          className="copy-btn"
          onClick={() => onCopyPassword(info.edit_password, '編集用パスワード')}
          disabled={isCopyingPassword}
        >
          コピー
        </button>
      </div>
      <div className="password-item password-item--viewer">
        <span className="password-label password-label--viewer">👁 閲覧用パスワード</span>
        <code className="password-value">{info.view_password}</code>
        <button
          type="button"
          className="copy-btn"
          onClick={() => onCopyPassword(info.view_password, '閲覧用パスワード')}
          disabled={isCopyingPassword}
        >
          コピー
        </button>
      </div>
      <button
        type="button"
        className="btn-go-board"
        onClick={onOpenBoard}
      >
        ボードを開く →
      </button>
    </div>
  );
};

export default CreatedBoardInfo;
