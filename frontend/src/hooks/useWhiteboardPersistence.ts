import { useEffect } from 'react';
import type { BoardElement, ConnectionStatus } from '../types/whiteboard';

export interface UseWhiteboardPersistenceOptions {
  boardId: string;
  connectionStatus: ConnectionStatus;
  elements: BoardElement[];
  canEdit: () => boolean;
}

export const useWhiteboardPersistence = ({
  boardId,
  connectionStatus,
  elements,
  canEdit,
}: UseWhiteboardPersistenceOptions) => {
  useEffect(() => {
    const saveBoardToLocalStorage = (boardElements: BoardElement[]) => {
      try {
        const boardData = {
          boardId,
          timestamp: new Date().toISOString(),
          elements: boardElements,
        };
        localStorage.setItem(`board-${boardId}`, JSON.stringify(boardData));
      } catch (error) {
        console.error('Auto-save error:', error);
      }
    };

    if (connectionStatus === 'connected' && canEdit()) {
      saveBoardToLocalStorage(elements);
    }
  }, [boardId, connectionStatus, elements, canEdit]);
};
