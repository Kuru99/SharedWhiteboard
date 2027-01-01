import React from 'react';

export interface BoardCreateFormProps {
  title: string;
  visibility: 'public' | 'private';
  loading: boolean;
  onTitleChange: (title: string) => void;
  onVisibilityChange: (visibility: 'public' | 'private') => void;
  onSubmit: () => void;
  onCancel: () => void;
}

const BoardCreateForm: React.FC<BoardCreateFormProps> = ({
  title,
  visibility,
  loading,
  onTitleChange,
  onVisibilityChange,
  onSubmit,
  onCancel,
}) => {
  return (
    <div className="create-board-form">
      <h3 className="create-board-form-title">新しいボードを作成</h3>
      <div className="create-board-field">
        <label className="create-board-label" htmlFor="new-board-title">ボード名</label>
        <input
          id="new-board-title"
          type="text"
          placeholder="ボード名を入力..."
          value={title}
          onChange={(e) => onTitleChange(e.target.value)}
          onKeyPress={(e) => e.key === 'Enter' && onSubmit()}
        />
      </div>
      <div className="create-board-field">
        <span className="create-board-label">公開範囲</span>
        <div className="visibility-toggle" role="group" aria-label="公開範囲">
          <button
            className={`vis-btn ${visibility === 'public' ? 'active' : ''}`}
            onClick={() => onVisibilityChange('public')}
            type="button"
            aria-pressed={visibility === 'public'}
          >
            パブリック
          </button>
          <button
            className={`vis-btn ${visibility === 'private' ? 'active' : ''}`}
            onClick={() => onVisibilityChange('private')}
            type="button"
            aria-pressed={visibility === 'private'}
          >
            プライベート
          </button>
        </div>
        {visibility === 'private' ? (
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
        <button type="button" onClick={onSubmit} disabled={loading}>
          {loading ? '作成中...' : '作成'}
        </button>
        <button type="button" onClick={onCancel}>
          キャンセル
        </button>
      </div>
    </div>
  );
};

export default BoardCreateForm;
