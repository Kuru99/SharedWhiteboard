import React, { useEffect, useRef, useState } from 'react';
import type { CreatedBoardInfoData } from '../hooks/useBoardSelector';
import { CheckIcon, EyeIcon, LockIcon, PencilIcon } from './ui';

export interface CreatedBoardInfoProps {
  info: CreatedBoardInfoData;
  isCopyingPassword: boolean;
  onCopyPassword: (text: string, label: '編集用パスワード' | '閲覧用パスワード') => Promise<boolean>;
  onOpenBoard: () => void;
}

const CreatedBoardInfo: React.FC<CreatedBoardInfoProps> = ({
  info,
  isCopyingPassword,
  onCopyPassword,
  onOpenBoard,
}) => {
  const [copiedLabel, setCopiedLabel] = useState<'編集用パスワード' | '閲覧用パスワード' | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async (text: string, label: '編集用パスワード' | '閲覧用パスワード') => {
    const succeeded = await onCopyPassword(text, label);
    if (!succeeded) {
      setCopiedLabel(null);
      return;
    }
    setCopiedLabel(label);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setCopiedLabel(null);
      timerRef.current = null;
    }, 2000);
  };

  return (
    <div className="password-reveal" role="status" aria-live="polite">
      <div className="password-reveal-header">
        <p className="password-reveal-title">
          <LockIcon size={16} />
          <span>プライベートボードを作成しました</span>
        </p>
        <p className="password-reveal-subtitle">
          このパスワードは今後ここには表示されません。必ず控えてください。
        </p>
      </div>
      <div className="password-item password-item--editor">
        <span className="password-label password-label--editor">
          <PencilIcon size={14} />
          <span>編集用パスワード</span>
        </span>
        <div className="password-value-row">
          <code className="password-value">{info.edit_password}</code>
          <button
            type="button"
            className="copy-btn"
            onClick={() => handleCopy(info.edit_password, '編集用パスワード')}
            disabled={isCopyingPassword}
            aria-label={copiedLabel === '編集用パスワード' ? '編集用パスワードをコピー済み' : '編集用パスワードをコピー'}
          >
            {copiedLabel === '編集用パスワード' ? (
              <>
                <CheckIcon size={14} />
                <span>コピー済み</span>
              </>
            ) : (
              <span>コピー</span>
            )}
          </button>
        </div>
      </div>
      <div className="password-item password-item--viewer">
        <span className="password-label password-label--viewer">
          <EyeIcon size={14} />
          <span>閲覧用パスワード</span>
        </span>
        <div className="password-value-row">
          <code className="password-value">{info.view_password}</code>
          <button
            type="button"
            className="copy-btn"
            onClick={() => handleCopy(info.view_password, '閲覧用パスワード')}
            disabled={isCopyingPassword}
            aria-label={copiedLabel === '閲覧用パスワード' ? '閲覧用パスワードをコピー済み' : '閲覧用パスワードをコピー'}
          >
            {copiedLabel === '閲覧用パスワード' ? (
              <>
                <CheckIcon size={14} />
                <span>コピー済み</span>
              </>
            ) : (
              <span>コピー</span>
            )}
          </button>
        </div>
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
