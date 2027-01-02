import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getApiHost,
  getOwnerTokens,
  getStoredGuestIdentity,
  setGuestIdentity,
  withGuestIdentityLock,
} from '../utils/appSession';

export interface Board {
  id: string;
  title: string;
  visibility: 'public' | 'private';
  created_at?: string;
  updated_at?: string | null;
}

export interface BoardFeedback {
  type: 'success' | 'error';
  message: string;
}

export interface CreatedBoardInfoData {
  title: string;
  edit_password: string;
  view_password: string;
  board_id: string;
}

export interface UseBoardSelectorOptions {
  selectedBoardId: string;
  guestId: string;
  onBoardSelect: (boardId: string, visibility?: 'public' | 'private', title?: string) => void;
  onAccessTokenSet: (boardId: string, token: string) => void;
  onRoleUpdate: (role: 'editor' | 'viewer') => void;
  onGuestIdUpdate?: (guestId: string) => void;
}

const getOwnerTokenKey = (boardId: string) =>
  `sharedwhiteboard_owner_token_${boardId}`;

const getOwnerToken = (boardId: string): string =>
  localStorage.getItem(getOwnerTokenKey(boardId)) || '';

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

export const useBoardSelector = ({
  selectedBoardId,
  guestId,
  onBoardSelect,
  onAccessTokenSet,
  onRoleUpdate,
  onGuestIdUpdate,
}: UseBoardSelectorOptions) => {
  const [boards, setBoards] = useState<Board[]>([]);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newBoardTitle, setNewBoardTitle] = useState('');
  const [newBoardVisibility, setNewBoardVisibility] = useState<'public' | 'private'>('public');
  const [loading, setLoading] = useState(false);
  const [isDeletingBoard, setIsDeletingBoard] = useState(false);
  const deletingBoardRef = useRef(false);
  const [isCopyingPassword, setIsCopyingPassword] = useState(false);
  const [feedback, setFeedback] = useState<BoardFeedback | null>(null);
  // 作成直後のパスワード表示
  const [createdBoardInfo, setCreatedBoardInfo] = useState<CreatedBoardInfoData | null>(null);

  const fetchBoards = useCallback(async () => {
    try {
      const apiHost = getApiHost();
      const ownerTokens = getOwnerTokens();
      const response = Object.keys(ownerTokens).length > 0
        ? await fetch(`${apiHost}/api/boards/mine`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ owner_tokens: ownerTokens }),
          })
        : await fetch(`${apiHost}/api/boards`);
      if (!response.ok) {
        console.error('Failed to fetch boards:', response.status);
        return;
      }
      const data = await response.json();
      setBoards(data || []);
    } catch (error) {
      console.error('Failed to fetch boards:', error);
    }
  }, []);

  useEffect(() => {
    fetchBoards();
  }, [fetchBoards]);

  const handleCreateBoard = async () => {
    if (!newBoardTitle.trim()) {
      setFeedback({ type: 'error', message: 'ボード名を入力してください。' });
      return;
    }

    setLoading(true);
    setFeedback(null);
    try {
      const apiHost = getApiHost();
      const result = await withGuestIdentityLock(async () => {
        const stored = getStoredGuestIdentity();
        const effectiveGuestId = stored.guestId || guestId;
        const createPayload: {
          title: string;
          visibility: 'public' | 'private';
          owner_id: string;
          guest_token?: string;
        } = {
          title: newBoardTitle,
          visibility: newBoardVisibility,
          owner_id: effectiveGuestId,
        };
        if (stored.guestToken) {
          createPayload.guest_token = stored.guestToken;
        }
        const response = await fetch(`${apiHost}/api/boards/create`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(createPayload),
        });
        if (!response.ok) {
          const errorText = await response.text();
          return { ok: false as const, status: response.status, errorText };
        }
        const data = await response.json();
        setGuestIdentity(data.guest_id, data.guest_token);
        return { ok: true as const, data };
      });

      if (result.ok) {
        const { data } = result;
        if (typeof data.guest_id === 'string' && data.guest_id) {
          onGuestIdUpdate?.(data.guest_id);
        }
        if (typeof data.owner_token === 'string' && data.owner_token) {
          localStorage.setItem(
            getOwnerTokenKey(data.board.id),
            data.owner_token
          );
        }
        const newBoard: Board = {
          ...data.board,
          visibility: data.board.visibility || 'public',
        };
        setBoards((currentBoards) => [...currentBoards, newBoard]);
        setNewBoardTitle('');
        setShowCreateForm(false);

        if (data.board.visibility === 'private') {
          // プライベートの場合はパスワードを表示してアクセストークンを保存
          if (data.access_token) {
            onAccessTokenSet(data.board.id, data.access_token);
            onRoleUpdate('editor');
          }
          setCreatedBoardInfo({
            title: data.board.title,
            edit_password: data.board.edit_password,
            view_password: data.board.view_password,
            board_id: data.board.id,
          });
        } else {
          onBoardSelect(newBoard.id, newBoard.visibility, newBoard.title);
        }
      } else {
        console.error('Create board failed:', result.status, result.errorText);
        setFeedback({
          type: 'error',
          message: 'ボードを作成できませんでした。時間をおいてもう一度お試しください。',
        });
      }
    } catch (error) {
      console.error('Failed to create board:', error);
      setFeedback({
        type: 'error',
        message: '通信エラーが発生しました。接続状態を確認してもう一度お試しください。',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteBoard = async (boardId: string, boardTitle: string): Promise<boolean> => {
    if (deletingBoardRef.current) return false;
    deletingBoardRef.current = true;
    setIsDeletingBoard(true);
    setFeedback(null);
    try {
      const apiHost = getApiHost();
      const response = await fetch(`${apiHost}/api/boards/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          boardId,
          owner_token: getOwnerToken(boardId),
        }),
      });

      if (response.ok) {
        const remainingBoards = boards.filter((board) => board.id !== boardId);
        setBoards(remainingBoards);

        if (selectedBoardId === boardId) {
          const nextBoard = remainingBoards[0];
          if (nextBoard) {
            onBoardSelect(nextBoard.id, nextBoard.visibility, nextBoard.title);
          } else {
            onBoardSelect('');
          }
        }
        setFeedback({
          type: 'success',
          message: `「${boardTitle}」を削除しました。`,
        });
        return true;
      } else {
        const errorText = await response.text();
        console.error('Delete board failed:', response.status, errorText);
        if (response.status === 401 || response.status === 403) {
          setFeedback({
            type: 'error',
            message: 'このボードを削除する権限がありません。作成者のみ削除できます。',
          });
        } else {
          setFeedback({
            type: 'error',
            message: 'ボードを削除できませんでした。時間をおいてもう一度お試しください。',
          });
        }
        return false;
      }
    } catch (error) {
      console.error('Failed to delete board:', error);
      setFeedback({
        type: 'error',
        message: '通信エラーが発生しました。接続状態を確認してもう一度お試しください。',
      });
      return false;
    } finally {
      deletingBoardRef.current = false;
      setIsDeletingBoard(false);
    }
  };

  const copyToClipboard = async (text: string, label: '編集用パスワード' | '閲覧用パスワード'): Promise<boolean> => {
    if (isCopyingPassword) return false;
    setIsCopyingPassword(true);
    try {
      const succeeded = await copyTextToClipboard(text);
      if (succeeded) {
        setFeedback({
          type: 'success',
          message: `${label}をコピーしました。`,
        });
        return true;
      } else {
        setFeedback({
          type: 'error',
          message: `${label}をコピーできませんでした。手動でコピーしてください。`,
        });
        return false;
      }
    } finally {
      setIsCopyingPassword(false);
    }
  };

  const toggleCreateForm = () => {
    setShowCreateForm((prev) => !prev);
    setCreatedBoardInfo(null);
    setFeedback(null);
  };

  const cancelCreateForm = () => {
    setShowCreateForm(false);
    setFeedback(null);
  };

  const openCreatedBoard = () => {
    if (!createdBoardInfo) return;
    onBoardSelect(createdBoardInfo.board_id, 'private', createdBoardInfo.title);
    setCreatedBoardInfo(null);
  };

  return {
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
  };
};
