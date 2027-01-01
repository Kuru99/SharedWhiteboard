import React, { useEffect, useRef } from 'react';
import { useBoardSelector } from '../hooks/useBoardSelector';
import BoardCreateForm from './BoardCreateForm';
import CreatedBoardInfo from './CreatedBoardInfo';
import BoardList from './BoardList';
import '../styles/BoardSelector.css';

interface BoardSelectorProps {
  selectedBoardId: string;
  guestId: string;
  openCreateFormRequest?: number;
  onBoardSelect: (boardId: string, visibility?: 'public' | 'private', title?: string) => void;
  onAccessTokenSet: (boardId: string, token: string) => void;
  onRoleUpdate: (role: 'editor' | 'viewer') => void;
}

const BoardSelector: React.FC<BoardSelectorProps> = ({
  selectedBoardId,
  guestId,
  openCreateFormRequest = 0,
  onBoardSelect,
  onAccessTokenSet,
  onRoleUpdate,
}) => {
  const {
    boards,
    showCreateForm,
    newBoardTitle,
    setNewBoardTitle,
    newBoardVisibility,
    setNewBoardVisibility,
    loading,
    isCopyingPassword,
    feedback,
    createdBoardInfo,
    handleCreateBoard,
    handleDeleteBoard,
    copyToClipboard,
    toggleCreateForm,
    cancelCreateForm,
    openCreatedBoard,
  } = useBoardSelector({
    selectedBoardId,
    guestId,
    onBoardSelect,
    onAccessTokenSet,
    onRoleUpdate,
  });

  const lastHandledRequestRef = useRef(0);

  useEffect(() => {
    if (openCreateFormRequest > lastHandledRequestRef.current) {
      lastHandledRequestRef.current = openCreateFormRequest;
      if (!showCreateForm) {
        toggleCreateForm();
      }
    }
  }, [openCreateFormRequest, showCreateForm, toggleCreateForm]);

  return (
    <div className="board-selector">
      <div className="board-selector-header">
        <h2>ホワイトボード</h2>
        <button type="button" className="btn-new-board" onClick={toggleCreateForm}>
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

      {createdBoardInfo && (
        <CreatedBoardInfo
          info={createdBoardInfo}
          isCopyingPassword={isCopyingPassword}
          onCopyPassword={copyToClipboard}
          onOpenBoard={openCreatedBoard}
        />
      )}

      {showCreateForm && (
        <BoardCreateForm
          title={newBoardTitle}
          visibility={newBoardVisibility}
          loading={loading}
          onTitleChange={setNewBoardTitle}
          onVisibilityChange={setNewBoardVisibility}
          onSubmit={handleCreateBoard}
          onCancel={cancelCreateForm}
        />
      )}

      <BoardList
        boards={boards}
        selectedBoardId={selectedBoardId}
        onSelectBoard={onBoardSelect}
        onDeleteBoard={handleDeleteBoard}
      />
    </div>
  );
};

export default BoardSelector;
