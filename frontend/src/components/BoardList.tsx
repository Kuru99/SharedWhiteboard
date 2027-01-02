import React, { useEffect, useRef, useState } from 'react';
import type { Board } from '../hooks/useBoardSelector';
import { ClearIcon, LockIcon, UnlockIcon } from './ui';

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
  const [openMenuBoardId, setOpenMenuBoardId] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const triggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    if (!openMenuBoardId) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (listRef.current && !listRef.current.contains(event.target as Node)) {
        setOpenMenuBoardId(null);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        const trigger = triggerRefs.current[openMenuBoardId];
        setOpenMenuBoardId(null);
        trigger?.focus();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenuBoardId]);

  return (
    <ul ref={listRef} className="board-list" aria-label="ボード一覧">
      {boards.length === 0 ? (
        <li className="no-boards">ボードがありません</li>
      ) : (
        boards.map((board) => {
          const isMenuOpen = openMenuBoardId === board.id;
          const isPrivate = board.visibility === 'private';
          const popoverId = `board-menu-${board.id}`;

          return (
            <li
              key={board.id}
              className={`board-item ${selectedBoardId === board.id ? 'active' : ''} ${isMenuOpen ? 'menu-open' : ''}`}
            >
              <button
                type="button"
                className="board-select-button"
                onClick={() => {
                  setOpenMenuBoardId(null);
                  onSelectBoard(board.id, board.visibility, board.title);
                }}
                aria-pressed={selectedBoardId === board.id}
                aria-label={`${board.title}（${isPrivate ? '非公開' : '公開'}）`}
              >
                <span className="board-visibility-icon" aria-hidden="true">
                  {isPrivate ? <LockIcon size={16} /> : <UnlockIcon size={16} />}
                </span>
                <span className="board-details">
                  <span className="board-title">{board.title}</span>
                  <span className="board-meta">
                    <span className="board-visibility-label">
                      {isPrivate ? '非公開' : '公開'}
                    </span>
                    <span className="board-updated-at">{formatUpdatedAt(board.updated_at)}</span>
                  </span>
                </span>
              </button>
              <div
                className="board-menu-wrapper"
                onBlur={(e) => {
                  if (isMenuOpen && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setOpenMenuBoardId(null);
                  }
                }}
              >
                <button
                  ref={(el) => {
                    triggerRefs.current[board.id] = el;
                  }}
                  type="button"
                  className="board-menu-trigger"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenMenuBoardId((current) => (current === board.id ? null : board.id));
                  }}
                  aria-label={`「${board.title}」の操作メニュー`}
                  aria-expanded={isMenuOpen}
                  aria-controls={isMenuOpen ? popoverId : undefined}
                  title="操作メニュー"
                >
                  <span aria-hidden="true">…</span>
                </button>
                {isMenuOpen && (
                  <div id={popoverId} className="board-menu-popover">
                    <button
                      type="button"
                      className="board-menu-item board-menu-item--danger"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenMenuBoardId(null);
                        onDeleteBoard(board.id, board.title);
                      }}
                    >
                      <ClearIcon size={15} />
                      <span>削除</span>
                    </button>
                  </div>
                )}
              </div>
            </li>
          );
        })
      )}
    </ul>
  );
};

export default BoardList;
