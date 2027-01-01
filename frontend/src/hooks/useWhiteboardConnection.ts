import { useCallback, useEffect, useRef, useState } from 'react';
import type { BoardElement, ConnectionStatus } from '../types/whiteboard';
import type { IncomingDrawStepData, IncomingTextData } from '../utils/whiteboardElements';

export type OutgoingWhiteboardMessage =
  | {
      type: 'draw_step';
      id: string;
      undoId: string;
      x0: number;
      y0: number;
      x1: number;
      y1: number;
      color: string;
      width: number;
    }
  | {
      type: 'text';
      id: string;
      undoId: string;
      x: number;
      y: number;
      text: string;
      color: string;
      fontSize: number;
    }
  | { type: 'undo' }
  | { type: 'clear' };

export interface UseWhiteboardConnectionOptions {
  boardId: string;
  guestId: string;
  accessToken?: string;
  elements: BoardElement[];
  onRoleUpdate?: (role: 'editor' | 'viewer') => void;
  onResetBoardState: () => void;
  onConnectionOpen: () => void;
  onDisconnect: () => void;
  onDrawStep: (data: IncomingDrawStepData) => void;
  onText: (data: IncomingTextData) => void;
  onUndo: (id: string, undoOwner: string, undoId: string) => void;
  onClear: () => void;
}

const getApiHost = () => {
  const envHost = import.meta.env.VITE_API_BASE_URL;
  if (envHost && envHost !== '') {
    return envHost;
  }
  const protocol = window.location.protocol === 'https:' ? 'https:' : 'http:';
  return `${protocol}//${window.location.hostname}:8000`;
};

const getWebSocketHost = () => {
  const envHost = import.meta.env.VITE_WS_BASE_URL;
  if (envHost && envHost !== '') {
    return envHost;
  }
  return getApiHost().replace(/^http/, 'ws');
};

export const useWhiteboardConnection = ({
  boardId,
  guestId,
  accessToken = '',
  elements,
  onRoleUpdate,
  onResetBoardState,
  onConnectionOpen,
  onDisconnect,
  onDrawStep,
  onText,
  onUndo,
  onClear,
}: UseWhiteboardConnectionOptions) => {
  const socketRef = useRef<WebSocket | null>(null);

  // このクライアントを一意に識別するID（エコーバック防止用）
  const clientIdRef = useRef<string>(`${Date.now()}-${Math.random().toString(36).substr(2, 9)}`);
  const connectionIdRef = useRef<string>(`${Date.now()}-${Math.random().toString(36).substr(2, 9)}`);
  const undoOwnerRef = useRef(guestId);

  const [role, setRole] = useState<'editor' | 'viewer'>('editor');
  const [connectionStatus, setConnectionStatusState] = useState<ConnectionStatus>('connecting');
  const connectionStatusRef = useRef<ConnectionStatus>('connecting');
  const [syncCompleteReceived, setSyncCompleteReceived] = useState(false);
  const syncCompleteReceivedRef = useRef(false);
  const socketBoardIdRef = useRef(boardId);

  const boardIdRef = useRef(boardId);
  boardIdRef.current = boardId;

  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;

  const callbacksRef = useRef({
    onRoleUpdate,
    onResetBoardState,
    onConnectionOpen,
    onDisconnect,
    onDrawStep,
    onText,
    onUndo,
    onClear,
  });
  callbacksRef.current = {
    onRoleUpdate,
    onResetBoardState,
    onConnectionOpen,
    onDisconnect,
    onDrawStep,
    onText,
    onUndo,
    onClear,
  };

  const setConnectionStatus = useCallback((status: ConnectionStatus) => {
    connectionStatusRef.current = status;
    setConnectionStatusState(status);
  }, []);

  const canEdit = useCallback(() => (
    socketBoardIdRef.current === boardIdRef.current &&
    connectionStatusRef.current === 'connected' &&
    socketRef.current?.readyState === WebSocket.OPEN
  ), []);

  const sendMessage = useCallback((payload: OutgoingWhiteboardMessage): boolean => {
    const socket = socketRef.current;
    if (!socket) return false;
    socket.send(
      JSON.stringify({
        ...payload,
        clientId: clientIdRef.current,
        connectionId: connectionIdRef.current,
      })
    );
    return true;
  }, []);

  useEffect(() => {
    // ボード切り替え時は前のボード内容をクリア
    callbacksRef.current.onResetBoardState();
    socketBoardIdRef.current = boardId;
    setConnectionStatus('connecting');
    syncCompleteReceivedRef.current = false;
    setSyncCompleteReceived(false);

    const wsHost = getWebSocketHost();
    connectionIdRef.current = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const currentAccessToken = accessTokenRef.current;
    const tokenParam = currentAccessToken ? `&accessToken=${encodeURIComponent(currentAccessToken)}` : '';
    let active = true;
    let reconnectTimer: number | null = null;
    let syncTimer: number | null = null;
    let reconnectAttempt = 0;
    let socket: WebSocket | null = null;

    const connect = () => {
      if (!active) return;
      syncCompleteReceivedRef.current = false;
      setSyncCompleteReceived(false);
      connectionIdRef.current = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      const nextSocket = new WebSocket(`${wsHost}/ws?boardId=${boardId}${tokenParam}`);
      socket = nextSocket;
      socketRef.current = nextSocket;

      nextSocket.onopen = () => {
        if (!active || socketRef.current !== nextSocket) return;
        callbacksRef.current.onConnectionOpen();
        setConnectionStatus('syncing');
        syncTimer = window.setTimeout(() => {
          if (
            active &&
            socketRef.current === nextSocket &&
            !syncCompleteReceivedRef.current
          ) {
            console.error(`WebSocket initial sync timed out for board ${boardId}`);
            nextSocket.close();
          }
        }, 15_000);
      };

      nextSocket.onmessage = (event) => {
        if (!active || socketRef.current !== nextSocket) return;
        try {
          const data = JSON.parse(event.data);
          if (data.type === 'role') {
            const r = data.role as 'editor' | 'viewer';
            if (typeof data.guestId === 'string' && data.guestId) {
              undoOwnerRef.current = data.guestId;
            }
            setRole(r);
            if (callbacksRef.current.onRoleUpdate) callbacksRef.current.onRoleUpdate(r);
            return;
          }
          if (data.type === 'sync_complete') {
            if (data.boardId !== boardId) {
              console.error(`WebSocket sync-complete board mismatch: received ${data.boardId}, expected ${boardId}`);
              return;
            }
            if (syncTimer !== null) {
              window.clearTimeout(syncTimer);
              syncTimer = null;
            }
            reconnectAttempt = 0;
            syncCompleteReceivedRef.current = true;
            setSyncCompleteReceived(true);
            return;
          }
          // 同じ接続からの即時エコーだけ無視し、再接続時の履歴は受け取る
          if (
            data.clientId === clientIdRef.current &&
            data.connectionId === connectionIdRef.current &&
            data.type !== 'undo'
          ) return;

          if (data.type === 'draw_step') {
            callbacksRef.current.onDrawStep(data);
          } else if (data.type === 'text') {
            callbacksRef.current.onText(data);
          } else if (data.type === 'undo') {
            callbacksRef.current.onUndo(data.id, data.undoOwner, data.undoId);
          } else if (data.type === 'clear') {
            callbacksRef.current.onClear();
          }
        } catch (e) {
          console.error('Error parsing WS message:', e);
        }
      };

      nextSocket.onclose = (event) => {
        if (!active || socketRef.current !== nextSocket) return;
        socketRef.current = null;
        if (syncTimer !== null) {
          window.clearTimeout(syncTimer);
          syncTimer = null;
        }
        syncCompleteReceivedRef.current = false;
        setSyncCompleteReceived(false);
        callbacksRef.current.onDisconnect();
        setConnectionStatus('disconnected');
        if (event.code !== 1000) {
          console.warn(`WebSocket disconnected for board ${boardId} (${event.code}): ${event.reason || 'no reason'}`);
        }

        const delay = Math.min(1000 * (2 ** Math.min(reconnectAttempt, 4)), 10000);
        reconnectAttempt += 1;
        reconnectTimer = window.setTimeout(() => {
          if (!active) return;
          setConnectionStatus('reconnecting');
          connect();
        }, delay);
      };
    };

    connect();

    return () => {
      active = false;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (syncTimer !== null) window.clearTimeout(syncTimer);
      if (socketRef.current === socket) socketRef.current = null;
      socket?.close();
    };
  }, [boardId, setConnectionStatus]);

  useEffect(() => {
    if (!syncCompleteReceived || connectionStatusRef.current !== 'syncing') return;
    let firstFrame = 0;
    let secondFrame = 0;
    firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        const socket = socketRef.current;
        if (
          syncCompleteReceivedRef.current &&
          socket?.readyState === WebSocket.OPEN &&
          connectionStatusRef.current === 'syncing'
        ) {
          setConnectionStatus('connected');
        }
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
    };
  }, [elements, syncCompleteReceived, setConnectionStatus]);

  return {
    role,
    connectionStatus,
    undoOwnerRef,
    canEdit,
    sendMessage,
  };
};
