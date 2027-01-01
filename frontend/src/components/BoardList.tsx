import React from 'react';
import type { Board } from '../hooks/useBoardSelector';

export interface BoardListProps {
  boards: Board[];
  selectedBoardId: string;
  onSelectBoard: (boardId: string, visibility?: 'public' | 'private', title?: string) => void;
  onDeleteBoard: (boardId: string, boardTitle: string) => void;
}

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

const BoardList: React.FC<BoardListProps> = ({
  boards,
  selectedBoardId,
  onSelectBoard,
  onDeleteBoard,
}) => {
  return (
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
              onClick={() => onSelectBoard(board.id, board.visibility, board.title)}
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
                onDeleteBoard(board.id, board.title);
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
  );
};

export default BoardList;
