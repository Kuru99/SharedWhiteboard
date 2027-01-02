import React, { useEffect, useRef, useState } from 'react';
import { useBoardSelector } from '../hooks/useBoardSelector';
import BoardCreateForm from './BoardCreateForm';
import CreatedBoardInfo from './CreatedBoardInfo';
import BoardList from './BoardList';
import { Button, Modal } from './ui';
import '../styles/BoardSelector.css';

interface BoardSelectorProps {
  selectedBoardId: string;
  guestId: string;
  openCreateFormRequest?: number;
  onBoardSelect: (boardId: string, visibility?: 'public' | 'private', title?: string) => void;
  onAccessTokenSet: (boardId: string, token: string) => void;
  onRoleUpdate: (role: 'editor' | 'viewer') => void;
  onGuestIdUpdate?: (guestId: string) => void;
}

const BoardSelector: React.FC<BoardSelectorProps> = ({
  selectedBoardId,
  guestId,
  openCreateFormRequest = 0,
  onBoardSelect,
  onAccessTokenSet,
  onRoleUpdate,
  onGuestIdUpdate,
}) => {
  const {
    boards,
    showCreateForm,
    newBoardTitle,
    setNewBoardTitle,
    newBoardVisibility,
    setNewBoardVisibility,
    loading,
    isDeletingBoard,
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
    onGuestIdUpdate,
  });

  const [boardToDelete, setBoardToDelete] = useState<{ id: string; title: string } | null>(null);
  const lastHandledRequestRef = useRef(0);

  useEffect(() => {
    if (openCreateFormRequest > lastHandledRequestRef.current) {
      lastHandledRequestRef.current = openCreateFormRequest;
      if (!showCreateForm) {
        toggleCreateForm();
      }
    }
  }, [openCreateFormRequest, showCreateForm, toggleCreateForm]);

  const handleConfirmDelete = async () => {
    if (!boardToDelete || isDeletingBoard) return;
    const target = boardToDelete;
    await handleDeleteBoard(target.id, target.title);
    setBoardToDelete(null);
  };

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
        onDeleteBoard={(boardId, boardTitle) => setBoardToDelete({ id: boardId, title: boardTitle })}
      />

      <Modal
        open={boardToDelete !== null}
        onClose={() => {
          if (!isDeletingBoard) setBoardToDelete(null);
        }}
        size="sm"
        title="ボードの削除確認"
        footer={
          <div className="board-delete-confirm-actions">
            <Button
              variant="secondary"
              onClick={() => setBoardToDelete(null)}
              disabled={isDeletingBoard}
            >
              キャンセル
            </Button>
            <Button
              variant="danger"
              onClick={handleConfirmDelete}
              disabled={isDeletingBoard}
            >
              {isDeletingBoard ? '削除中…' : '削除する'}
            </Button>
          </div>
        }
      >
        <p className="board-delete-confirm-text">
          「<strong>{boardToDelete?.title}</strong>」を削除します。
        </p>
        <p className="board-delete-confirm-warning">
          この操作は取り消せません。本当に削除しますか？
        </p>
      </Modal>
    </div>
  );
};

export default BoardSelector;
