import React, { useRef, useEffect, useState } from 'react';

interface Point {
  x: number;
  y: number;
}

interface LineElement {
  id: string;
  type: 'line';
  undoOwner: string;
  undoId: string;
  points: Point[];
  color: string;
  width: number;
}

interface TextElement {
  id: string;
  type: 'text';
  undoOwner: string;
  undoId: string;
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
}

type BoardElement = LineElement | TextElement;

type Tool = 'pencil' | 'eraser' | 'text';
type ConnectionStatus = 'connecting' | 'syncing' | 'connected' | 'disconnected' | 'reconnecting';

const colors = ['#000000', '#eb4d4b', '#6ab04c', '#22a6b3', '#be2edd', '#f0932b'];
const MOBILE_TOOLBAR_BREAKPOINT = 600;
const MOBILE_TOOLBAR_MARGIN = 12;
const connectionStatusLabels: Record<ConnectionStatus, string> = {
  connecting: '接続中',
  syncing: '同期中',
  connected: '接続済み',
  disconnected: '切断',
  reconnecting: '再接続中',
};

interface WhiteboardProps {
  boardId: string;
  guestId: string;
  accessToken?: string;
  onRoleUpdate?: (role: 'editor' | 'viewer') => void;
}

const Whiteboard: React.FC<WhiteboardProps> = ({ boardId, guestId, accessToken = '', onRoleUpdate }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const socketRef = useRef<WebSocket | null>(null);

  // このクライアントを一意に識別するID（エコーバック防止用）
  const clientIdRef = useRef<string>(`${Date.now()}-${Math.random().toString(36).substr(2, 9)}`);
  const connectionIdRef = useRef<string>(`${Date.now()}-${Math.random().toString(36).substr(2, 9)}`);
  const undoOwnerRef = useRef(guestId);

  // ホワイトボードの状態
  const [elements, setElements] = useState<BoardElement[]>([]);
  const [tool, setTool] = useState<Tool>('pencil');
  const [color, setColor] = useState('#000000');
  const [width, setWidth] = useState(3);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  // ロール（editor / viewer）
  const [role, setRole] = useState<'editor' | 'viewer'>('editor');
  const [connectionStatus, setConnectionStatusState] = useState<ConnectionStatus>('connecting');
  const connectionStatusRef = useRef<ConnectionStatus>('connecting');
  const [syncCompleteReceived, setSyncCompleteReceived] = useState(false);
  const syncCompleteReceivedRef = useRef(false);
  const socketBoardIdRef = useRef(boardId);

  const setConnectionStatus = (status: ConnectionStatus) => {
    connectionStatusRef.current = status;
    setConnectionStatusState(status);
  };

  const canEdit = () => (
    socketBoardIdRef.current === boardId &&
    connectionStatusRef.current === 'connected' &&
    socketRef.current?.readyState === WebSocket.OPEN
  );

  // 描画・パン用の内部状態
  const [isDrawing, setIsDrawing] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const currentLineId = useRef<string | null>(null);
  const lastPos = useRef<Point>({ x: 0, y: 0 });
  const touchStartPan = useRef({ x: 0, y: 0 });
  const touchStartMidpoint = useRef<Point>({ x: 0, y: 0 });
  const panStartPointer = useRef<Point>({ x: 0, y: 0 });
  const currentUndoId = useRef<string | null>(null);

  // RAF描画用Ref（Reactのレンダーサイクルを介さずキャンバスを直接更新）
  const elementsRef = useRef<BoardElement[]>([]);
  const currentStrokeRef = useRef<LineElement | null>(null);
  const currentStrokePointsRef = useRef<Point[]>([]);
  const panOffsetRef = useRef({ x: 0, y: 0 });
  const rafRef = useRef<number | null>(null);

  // テキスト入力オーバーレイ用の状態
  const inputRef = useRef<HTMLInputElement>(null);
  const [textInput, setTextInput] = useState<{
    x: number;
    y: number;
    worldX: number;
    worldY: number;
  } | null>(null);
  const [textValue, setTextValue] = useState('');

  // テキスト入力表示時、確実にフォーカスを当てる
  useEffect(() => {
    if (textInput && inputRef.current) {
      // 少し遅延を入れてレンダリング完了後にフォーカスさせる
      const timer = setTimeout(() => {
        inputRef.current?.focus();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [textInput]);

  // パレット（ツールバー）制御: 表示 / 位置 / サイズ / 移動モード
  const [paletteVisible, setPaletteVisible] = useState(true);
  const [paletteScale, setPaletteScale] = useState(1);
  const [isMovingMode, setIsMovingMode] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(() => (
    typeof window === 'undefined' || !window.matchMedia(`(max-width: ${MOBILE_TOOLBAR_BREAKPOINT}px)`).matches
  ));
  const [isMobileToolbar, setIsMobileToolbar] = useState(() => (
    typeof window !== 'undefined' && window.matchMedia(`(max-width: ${MOBILE_TOOLBAR_BREAKPOINT}px)`).matches
  ));
  const mobileToolbarRef = useRef(isMobileToolbar);
  const mobilePaletteOffsetRef = useRef({ x: 0, y: 0 });
  const [mobilePaletteOffset, setMobilePaletteOffset] = useState({ x: 0, y: 0 });
  const palettePosRef = useRef<{ top: number; left: number | null }>({ top: 20, left: null });
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef<{ x: number; y: number; startLeft: number | null; startTop: number; pointerId?: number } | null>(null);
  const capturedElementRef = useRef<Element | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);

  const getMobileViewportSize = () => ({
    width: window.visualViewport?.width ?? window.innerWidth,
    height: window.visualViewport?.height ?? window.innerHeight,
  });

  const writeMobilePaletteOffset = (offset: { x: number; y: number }) => {
    if (!toolbarRef.current) return;
    toolbarRef.current.style.setProperty('--toolbar-offset-x', `${offset.x}px`);
    toolbarRef.current.style.setProperty('--toolbar-offset-y', `${offset.y}px`);
  };

  // 現在のツールバー矩形を基準に、表示領域内へオフセットを収める。
  const clampMobilePaletteOffset = (offset: { x: number; y: number }) => {
    const toolbar = toolbarRef.current;
    if (!toolbar || toolbar.getClientRects().length === 0) return offset;

    const currentX = parseFloat(toolbar.style.getPropertyValue('--toolbar-offset-x')) || 0;
    const currentY = parseFloat(toolbar.style.getPropertyValue('--toolbar-offset-y')) || 0;
    const rect = toolbar.getBoundingClientRect();
    const baseLeft = rect.left - currentX;
    const baseRight = rect.right - currentX;
    const baseTop = rect.top - currentY;
    const baseBottom = rect.bottom - currentY;
    const viewport = getMobileViewportSize();

    const minX = MOBILE_TOOLBAR_MARGIN - baseLeft;
    const maxX = viewport.width - MOBILE_TOOLBAR_MARGIN - baseRight;
    const minY = MOBILE_TOOLBAR_MARGIN - baseTop;
    const maxY = viewport.height - MOBILE_TOOLBAR_MARGIN - baseBottom;
    const clampAxis = (value: number, min: number, max: number) => (
      min <= max ? Math.min(max, Math.max(min, value)) : (min + max) / 2
    );

    return {
      x: clampAxis(offset.x, minX, maxX),
      y: clampAxis(offset.y, minY, maxY),
    };
  };

  useEffect(() => {
    const mediaQuery = window.matchMedia(`(max-width: ${MOBILE_TOOLBAR_BREAKPOINT}px)`);
    const updateViewport = () => {
      mobileToolbarRef.current = mediaQuery.matches;
      setIsMobileToolbar(mediaQuery.matches);
      setSettingsOpen(!mediaQuery.matches);
    };
    updateViewport();
    mediaQuery.addEventListener('change', updateViewport);
    return () => mediaQuery.removeEventListener('change', updateViewport);
  }, []);

  useEffect(() => {
    const clampAfterResize = () => {
      if (!mobileToolbarRef.current) return;
      window.requestAnimationFrame(() => {
        const clamped = clampMobilePaletteOffset(mobilePaletteOffsetRef.current);
        writeMobilePaletteOffset(clamped);
        if (clamped.x !== mobilePaletteOffsetRef.current.x || clamped.y !== mobilePaletteOffsetRef.current.y) {
          mobilePaletteOffsetRef.current = clamped;
          setMobilePaletteOffset(clamped);
        }
        if (paletteScale > 1) setPaletteScale(1);
      });
    };

    window.addEventListener('resize', clampAfterResize);
    window.visualViewport?.addEventListener('resize', clampAfterResize);
    clampAfterResize();
    return () => {
      window.removeEventListener('resize', clampAfterResize);
      window.visualViewport?.removeEventListener('resize', clampAfterResize);
    };
  }, [isMobileToolbar, paletteScale, mobilePaletteOffset, settingsOpen]);

  const startPaletteDrag = (e: React.PointerEvent) => {
    const clientX = e.clientX;
    const clientY = e.clientY;
    isDraggingRef.current = true;
    const isMobile = mobileToolbarRef.current;
    dragStartRef.current = {
      x: clientX,
      y: clientY,
      startLeft: isMobile ? mobilePaletteOffsetRef.current.x : palettePosRef.current.left,
      startTop: isMobile ? mobilePaletteOffsetRef.current.y : palettePosRef.current.top,
      pointerId: e.pointerId,
    };
    try {
      const el = e.currentTarget as Element | null;
      if (el && (el as any).setPointerCapture) {
        (el as any).setPointerCapture(e.pointerId);
        capturedElementRef.current = el;
      } else if ((e.target as Element) && (e.target as Element).setPointerCapture) {
        (e.target as Element).setPointerCapture(e.pointerId);
        capturedElementRef.current = e.target as Element;
      }
    } catch (err) {
      // ignore
    }
  };

  // Decide whether dragging should start when pointerdown occurs on toolbar.
  const shouldStartDrag = (e: React.PointerEvent) => {
    // Only allow drag if moving mode is enabled
    if (!isMovingMode) return false;
    
    // Only start drag for primary button (left click) or touch/pen interactions
    if (!(e.button === 0 || e.pointerType === 'touch' || e.pointerType === 'pen')) return false;

    // If target is an interactive control (including the moving mode button), don't start drag
    let el: Element | null = e.target as Element | null;
    while (el && el !== document.body) {
      const tag = el.tagName && el.tagName.toUpperCase();
      if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'A') return false;
      const cls = el.classList || [];
      if (cls.contains('tool-btn') || cls.contains('color-btn') || cls.contains('action-btn') || cls.contains('clear-btn') || cls.contains('width-slider') || cls.contains('move-mode-btn')) return false;
      // stop if we've reached the toolbar container
      if (cls.contains('toolbar')) break;
      el = el.parentElement;
    }
    return true;
  };

  const onPalettePointerMove = (e: PointerEvent) => {
    if (!isDraggingRef.current || !dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    if (mobileToolbarRef.current) {
      const nextOffset = clampMobilePaletteOffset({
        x: (dragStartRef.current.startLeft ?? 0) + dx,
        y: (dragStartRef.current.startTop ?? 0) + dy,
      });
      writeMobilePaletteOffset(nextOffset);
      return;
    }
    const newLeft = (dragStartRef.current.startLeft ?? window.innerWidth / 2) + dx;
    const newTop = Math.max(0, dragStartRef.current.startTop + dy);
    // Reactの再レンダリングを回避するため、DOMを直接操作して追従させる
    if (toolbarRef.current) {
      toolbarRef.current.style.left = `${newLeft}px`;
      toolbarRef.current.style.top = `${newTop}px`;
    }
  };

  const endPaletteDrag = (e?: PointerEvent) => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    const dragStart = dragStartRef.current;
    if (mobileToolbarRef.current && dragStart) {
      let offsetX = dragStart.startLeft ?? 0;
      let offsetY = dragStart.startTop ?? 0;
      if (toolbarRef.current) {
        const styleOffsetX = parseFloat(toolbarRef.current.style.getPropertyValue('--toolbar-offset-x'));
        const styleOffsetY = parseFloat(toolbarRef.current.style.getPropertyValue('--toolbar-offset-y'));
        if (!Number.isNaN(styleOffsetX)) offsetX = styleOffsetX;
        if (!Number.isNaN(styleOffsetY)) offsetY = styleOffsetY;
      } else if (e) {
        offsetX += e.clientX - dragStart.x;
        offsetY += e.clientY - dragStart.y;
      }
      const clampedOffset = clampMobilePaletteOffset({ x: offsetX, y: offsetY });
      mobilePaletteOffsetRef.current = clampedOffset;
      writeMobilePaletteOffset(clampedOffset);
      setMobilePaletteOffset(mobilePaletteOffsetRef.current);
      try {
        if (capturedElementRef.current && dragStart.pointerId !== undefined && (capturedElementRef.current as any).releasePointerCapture) {
          (capturedElementRef.current as any).releasePointerCapture(dragStart.pointerId);
        }
      } catch (error) {
        // Pointer capture may already have been released by the browser.
      }
      dragStartRef.current = null;
      capturedElementRef.current = null;
      savePaletteSettings();
      return;
    }
    // compute final position
    let finalLeft: number | null = palettePosRef.current.left;
    let finalTop: number = palettePosRef.current.top;
    
    if (toolbarRef.current) {
      const pl = parseFloat(toolbarRef.current.style.left || '0');
      const pt = parseFloat(toolbarRef.current.style.top || '0');
      finalLeft = isNaN(pl) ? finalLeft : pl;
      finalTop = isNaN(pt) ? finalTop : pt;
    } else if (e && dragStartRef.current) {
      const dx = e.clientX - dragStartRef.current.x;
      const dy = e.clientY - dragStartRef.current.y;
      finalLeft = (dragStartRef.current.startLeft ?? window.innerWidth / 2) + dx;
      finalTop = Math.max(0, dragStartRef.current.startTop + dy);
    }

    // commit position
    palettePosRef.current = { top: finalTop, left: finalLeft };

    // release pointer capture if we captured it
    try {
      const el = capturedElementRef.current;
      const pid = dragStartRef.current?.pointerId;
      if (el && pid !== undefined && (el as any).releasePointerCapture) {
        try { (el as any).releasePointerCapture(pid); } catch (e) { /* ignore */ }
      }
    } catch (e) {
      // ignore
    }
    capturedElementRef.current = null;
    dragStartRef.current = null;

    // force update and persist
    setPaletteScale((s) => s);
    savePaletteSettings();
  };

  useEffect(() => {
    window.addEventListener('pointermove', onPalettePointerMove);
    window.addEventListener('pointerup', endPaletteDrag);
    window.addEventListener('pointercancel', endPaletteDrag);
    return () => {
      window.removeEventListener('pointermove', onPalettePointerMove);
      window.removeEventListener('pointerup', endPaletteDrag);
      window.removeEventListener('pointercancel', endPaletteDrag);
    };
  }, []);

  // persist palette settings
  const PALETTE_KEY = 'sharedwhiteboard_palette_v1';
  const savePaletteSettings = () => {
    try {
      const data = {
        visible: paletteVisible,
        scale: paletteScale,
        pos: palettePosRef.current,
        isMovingMode: isMovingMode,
        mobileOffset: mobilePaletteOffsetRef.current,
      } as any;
      localStorage.setItem(PALETTE_KEY, JSON.stringify(data));
    } catch (e) {
      // ignore
    }
  };

  useEffect(() => {
    try {
      const raw = localStorage.getItem(PALETTE_KEY);
      if (raw) {
        const d = JSON.parse(raw);
        if (typeof d.visible === 'boolean') setPaletteVisible(d.visible);
        if (typeof d.scale === 'number') setPaletteScale(d.scale);
        if (d.pos && typeof d.pos.top === 'number') palettePosRef.current = { top: d.pos.top, left: d.pos.left ?? null };
        if (d.mobileOffset && typeof d.mobileOffset.x === 'number' && typeof d.mobileOffset.y === 'number') {
          mobilePaletteOffsetRef.current = { x: d.mobileOffset.x, y: d.mobileOffset.y };
          setMobilePaletteOffset(mobilePaletteOffsetRef.current);
        }
        if (typeof d.isMovingMode === 'boolean') setIsMovingMode(d.isMovingMode);
      }
    } catch (e) {
      // ignore
    }
  }, []);

  // save on changes
  useEffect(() => savePaletteSettings(), [paletteVisible, paletteScale, isMovingMode, mobilePaletteOffset]);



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

  // 1. WebSocketとCanvasリサイズの設定
  useEffect(() => {
    // ボード切り替え時は前のボード内容をクリア
    setElements([]);
    elementsRef.current = [];
    currentStrokeRef.current = null;
    currentStrokePointsRef.current = [];
    currentUndoId.current = null;
    socketBoardIdRef.current = boardId;
    setConnectionStatus('connecting');
    syncCompleteReceivedRef.current = false;
    setSyncCompleteReceived(false);

    const wsHost = getWebSocketHost();
    connectionIdRef.current = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const tokenParam = accessToken ? `&accessToken=${encodeURIComponent(accessToken)}` : '';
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
        setElements([]);
        elementsRef.current = [];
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
            if (onRoleUpdate) onRoleUpdate(r);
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
            handleIncomingDrawStep(data);
          } else if (data.type === 'text') {
            handleIncomingText(data);
          } else if (data.type === 'undo') {
            handleIncomingUndo(data.id, data.undoOwner, data.undoId);
          } else if (data.type === 'clear') {
            setElements([]);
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
        currentStrokeRef.current = null;
        currentStrokePointsRef.current = [];
        currentLineId.current = null;
        currentUndoId.current = null;
        setIsDrawing(false);
        setIsPanning(false);
        setTextInput(null);
        setTextValue('');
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

    const resizeCanvas = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const parent = canvas.parentElement;
        if (parent) {
          const width = parent.clientWidth;
          const height = parent.clientHeight;
          if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
          }
        }
      }
    };
    const canvasParent = canvasRef.current?.parentElement ?? null;
    const resizeObserver = canvasParent && typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(resizeCanvas)
      : null;
    if (canvasParent && resizeObserver) resizeObserver.observe(canvasParent);

    // グローバルキーボードショートカット
    const handleKeyDown = (e: KeyboardEvent) => {
      // 入力フィールドフォーカス中はショートカットを無視
      if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'TEXTAREA') {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      } else if (e.key === 'Escape') {
        setTool('pencil');
      } else if (e.key.toLowerCase() === 'p') {
        setTool('pencil');
      } else if (e.key.toLowerCase() === 'e') {
        setTool('eraser');
      } else if (e.key.toLowerCase() === 't') {
        setTool('text');
      } else if (e.key === '[') {
        setWidth((w) => Math.max(2, w - 1));
      } else if (e.key === ']') {
        setWidth((w) => Math.min(15, w + 1));
      } else if (['1', '2', '3', '4', '5', '6'].includes(e.key)) {
        const index = parseInt(e.key) - 1;
        if (index < colors.length) {
          setColor(colors[index]);
        }
      }
    };

    window.addEventListener('resize', resizeCanvas);
    window.addEventListener('keydown', handleKeyDown);
    resizeCanvas();
    connect();

    return () => {
      active = false;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (syncTimer !== null) window.clearTimeout(syncTimer);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', resizeCanvas);
      window.removeEventListener('keydown', handleKeyDown);
      if (socketRef.current === socket) socketRef.current = null;
      socket?.close();
    };
  }, [boardId]);

  // 2a. Refをstateと同期（RAFループから参照するため）
  useEffect(() => { elementsRef.current = elements; }, [elements]);
  useEffect(() => { panOffsetRef.current = panOffset; }, [panOffset]);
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
  }, [elements, syncCompleteReceived]);

  // 2b. RAFレンダーループ（Reactのレンダーサイクルと独立して60fps描画）
  useEffect(() => {
    const drawElement = (ctx: CanvasRenderingContext2D, el: BoardElement) => {
      if (el.type === 'line') {
        const line = el as LineElement;
        if (line.points.length < 1) return;
        ctx.beginPath();
        ctx.moveTo(line.points[0].x, line.points[0].y);
        for (let i = 1; i < line.points.length; i++) {
          ctx.lineTo(line.points[i].x, line.points[i].y);
        }
        ctx.strokeStyle = line.color;
        ctx.lineWidth = line.width;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.closePath();
      } else if (el.type === 'text') {
        const txt = el as TextElement;
        ctx.fillStyle = txt.color;
        ctx.font = `${txt.fontSize}px sans-serif`;
        ctx.textBaseline = 'top';
        ctx.fillText(txt.text, txt.x, txt.y);
      }
    };

    const render = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.save();
          ctx.translate(panOffsetRef.current.x, panOffsetRef.current.y);
          // コミット済み要素を描画
          elementsRef.current.forEach((el) => drawElement(ctx, el));
          // 描画中のストローク（stateに未コミット）を最前面に描画
          if (currentStrokeRef.current) {
            drawElement(ctx, currentStrokeRef.current);
          }
          ctx.restore();
        }
      }
      rafRef.current = requestAnimationFrame(render);
    };

    rafRef.current = requestAnimationFrame(render);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []); // マウント時に一度だけ起動

  // 3. WS受信ハンドラー
  // 座標はワールド座標（絶対値）で受信 → そのまま使用
  const handleIncomingDrawStep = (data: any) => {
    const { id, undoOwner, x0, y0, x1, y1, color: strokeColor, width: strokeWidth } = data;
    const undoId = typeof data.undoId === 'string' && data.undoId ? data.undoId : id;
    setElements((prev) => {
      const index = prev.findIndex((el) => el.id === id && el.undoOwner === undoOwner && el.undoId === undoId);
      if (index !== -1) {
        const line = prev[index] as LineElement;
        const lastPoint = line.points[line.points.length - 1];
        
        // 履歴内で同じ線の連続セグメントだけをつなぎ、重複したセグメントは無視する
        if (lastPoint && lastPoint.x === x0 && lastPoint.y === y0) {
          const updated = { ...line };
          updated.points = [...line.points, { x: x1, y: y1 }];
          const next = [...prev];
          next[index] = updated;
          return next;
        }
        return prev;
      } else {
        return [
          ...prev,
          {
            id,
            type: 'line',
            undoOwner,
            undoId,
            points: [
              { x: x0, y: y0 },
              { x: x1, y: y1 },
            ],
            color: strokeColor,
            width: strokeWidth,
          },
        ];
      }
    });
  };

  const handleIncomingText = (data: any) => {
    const { id, undoOwner, x, y, text, color: textColor, fontSize } = data;
    const undoId = typeof data.undoId === 'string' && data.undoId ? data.undoId : id;
    setElements((prev) => {
      if (prev.some((el) => el.id === id && el.undoOwner === undoOwner && el.undoId === undoId)) return prev;
      return [
        ...prev,
        { id, type: 'text', undoOwner, undoId, x, y, text, color: textColor, fontSize },
      ];
    });
  };

  const handleIncomingUndo = (id: string, undoOwner: string, undoId: string) => {
    const targetUndoId = undoId || id;
    setElements((prev) => prev.filter((el) => (
      el.id !== id || el.undoOwner !== undoOwner || el.undoId !== targetUndoId
    )));
  };

  // 4. マウス・タッチ操作ハンドラー
  const handleMouseDown = (e: React.MouseEvent | React.TouchEvent) => {
    // テキスト入力中は他操作を受け付けない
    if (textInput) return;
    // 閲覧者は描画不可
    if (role === 'viewer') return;

    const isTouch = 'touches' in e;

    if (isTouch) {
      const touchEvent = e as React.TouchEvent;
      if (touchEvent.touches.length === 2) {
        // 2本指：画面移動（パン）の開始
        setIsPanning(true);
        setIsDrawing(false);
        const mid = getTouchMidpoint(touchEvent);
        touchStartMidpoint.current = mid;
        touchStartPan.current = { ...panOffset };
        return;
      }
    } else {
      const mouseEvent = e as React.MouseEvent;
      if (mouseEvent.button === 1 || mouseEvent.button === 2 || mouseEvent.altKey) {
        // 中クリック / 右クリック / Alt+ドラッグ でパン
        e.preventDefault();
        setIsPanning(true);
        setIsDrawing(false);
        panStartPointer.current = getClientCoordinates(e);
        touchStartPan.current = { ...panOffset };
        return;
      }
    }

    if (!canEdit()) return;

    // 1本指またはマウス：描画のみ（テキスト配置はonClickで処理）
    if (tool !== 'text') {
      setIsDrawing(true);
      const worldPos = getWorldCoordinates(e);
      lastPos.current = worldPos;
      const id = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      const undoId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      currentLineId.current = id;
      currentUndoId.current = undoId;

      // 描画中ストロークをRefで初期化（setElements不要）
      const strokeColor = tool === 'eraser' ? '#ffffff' : color;
      const strokeWidth = tool === 'eraser' ? width * 4 : width;
      currentStrokePointsRef.current = [worldPos];
      currentStrokeRef.current = {
        id,
        type: 'line',
        undoOwner: undoOwnerRef.current,
        undoId,
        points: [worldPos],
        color: strokeColor,
        width: strokeWidth,
      };
    }
  };

  const handleCanvasClick = (e: React.MouseEvent) => {
    if (tool !== 'text') return;
    if (textInput) return; // すでに配置中の場合は何もしない
    if (role === 'viewer') return; // 閲覧者はテキスト入力不可
    if (!canEdit()) return;

    const pos = getClientCoordinates(e);
    const worldPos = getWorldCoordinates(e);
    setTextInput({
      x: pos.x,
      y: pos.y,
      worldX: worldPos.x,
      worldY: worldPos.y,
    });
    setTextValue('');
  };

  const handleMouseMove = (e: React.MouseEvent | React.TouchEvent) => {
    const isTouch = 'touches' in e;

    if (isTouch && isPanning) {
      // 2本指の画面移動処理
      const touchEvent = e as React.TouchEvent;
      if (touchEvent.touches.length === 2) {
        const mid = getTouchMidpoint(touchEvent);
        const dx = mid.x - touchStartMidpoint.current.x;
        const dy = mid.y - touchStartMidpoint.current.y;
        setPanOffset({
          x: touchStartPan.current.x + dx,
          y: touchStartPan.current.y + dy,
        });
      }
      return;
    }

    if (!isTouch && isPanning) {
      if ((e as React.MouseEvent).buttons === 0) {
        setIsPanning(false);
        return;
      }
      const current = getClientCoordinates(e);
      const dx = current.x - panStartPointer.current.x;
      const dy = current.y - panStartPointer.current.y;
      setPanOffset({
        x: touchStartPan.current.x + dx,
        y: touchStartPan.current.y + dy,
      });
      return;
    }

    if (!isDrawing) return;
    if (!canEdit()) {
      currentStrokeRef.current = null;
      currentStrokePointsRef.current = [];
      setIsDrawing(false);
      return;
    }

    const worldPos = getWorldCoordinates(e);
    const lineId = currentLineId.current;

    if (lineId) {
      const strokeColor = tool === 'eraser' ? '#ffffff' : color;
      const strokeWidth = tool === 'eraser' ? width * 4 : width;
      const undoId = currentUndoId.current || lineId;

      // setElements()を呼ばず、Refだけ更新 → RAFループが次フレームで描画
      const newPoints = [...currentStrokePointsRef.current, worldPos];
      currentStrokePointsRef.current = newPoints;
      currentStrokeRef.current = {
        id: lineId,
        type: 'line',
        undoOwner: undoOwnerRef.current,
        undoId,
        points: newPoints,
        color: strokeColor,
        width: strokeWidth,
      };

      // WebSocketで送信（ワールド座標をそのまま送信）
      if (canEdit()) {
        socketRef.current?.send(
          JSON.stringify({
            type: 'draw_step',
            clientId: clientIdRef.current,
            connectionId: connectionIdRef.current,
            id: lineId,
            undoId,
            x0: lastPos.current.x,
            y0: lastPos.current.y,
            x1: worldPos.x,
            y1: worldPos.y,
            color: strokeColor,
            width: strokeWidth,
          })
        );
      }
    }

    lastPos.current = worldPos;
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    setPanOffset((prev) => ({
      x: prev.x - e.deltaX,
      y: prev.y - e.deltaY,
    }));
  };

  const handleMouseUp = () => {
    // 描画中ストロークをstateにコミット（ここで初めてsetElementsを呼ぶ）
    if (currentStrokeRef.current) {
      const stroke = currentStrokeRef.current;
      const socket = socketRef.current;
      if (canEdit() && socket) {
        if (stroke.points.length === 1) {
          const point = stroke.points[0];
          socket.send(
            JSON.stringify({
              type: 'draw_step',
              clientId: clientIdRef.current,
              connectionId: connectionIdRef.current,
              id: stroke.id,
              undoId: stroke.undoId,
              x0: point.x,
              y0: point.y,
              x1: point.x,
              y1: point.y,
              color: stroke.color,
              width: stroke.width,
            })
          );
        }
        setElements((prev) => [...prev, stroke]);
      }
      currentStrokeRef.current = null;
      currentStrokePointsRef.current = [];
    }
    setIsDrawing(false);
    setIsPanning(false);
    currentLineId.current = null;
    currentUndoId.current = null;
  };

  // 5. 座標計算ヘルパー
  const getClientCoordinates = (e: React.MouseEvent | React.TouchEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();

    let clientX, clientY;
    if ('touches' in e) {
      if (e.touches.length === 0) return { x: 0, y: 0 };
      clientX = e.touches[0].clientX;
      clientY = e.touches[0].clientY;
    } else {
      clientX = e.clientX;
      clientY = e.clientY;
    }

    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  };

  const getWorldCoordinates = (e: React.MouseEvent | React.TouchEvent) => {
    const clientPos = getClientCoordinates(e);
    return {
      x: clientPos.x - panOffset.x,
      y: clientPos.y - panOffset.y,
    };
  };

  const getTouchMidpoint = (e: React.TouchEvent): Point => {
    const canvas = canvasRef.current;
    if (!canvas || e.touches.length < 2) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const t1 = e.touches[0];
    const t2 = e.touches[1];
    return {
      x: (t1.clientX + t2.clientX) / 2 - rect.left,
      y: (t1.clientY + t2.clientY) / 2 - rect.top,
    };
  };

  // 6. テキスト送信処理
  const submitText = () => {
    if (!textInput) return;
    if (!canEdit()) {
      setTextInput(null);
      setTextValue('');
      return;
    }

    if (textValue.trim() !== '') {
      const textId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      const undoId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      const fontSize = width * 5; // 太さスライダーを文字サイズに流用

      const newText: TextElement = {
        id: textId,
        type: 'text',
        undoOwner: undoOwnerRef.current,
        undoId,
        x: textInput.worldX,
        y: textInput.worldY,
        text: textValue,
        color: color,
        fontSize: fontSize,
      };

      const socket = socketRef.current;
      if (socket) {
        socket.send(
          JSON.stringify({
            type: 'text',
            clientId: clientIdRef.current,
            connectionId: connectionIdRef.current,
            id: textId,
            undoId,
            x: textInput.worldX,
            y: textInput.worldY,
            text: textValue,
            color: color,
            fontSize: fontSize,
          })
        );
        setElements((prev) => [...prev, newText]);
      }
    }

    setTextInput(null);
    setTextValue('');
  };

  // 7. アクションツールバー処理
  const handleUndo = () => {
    if (canEdit()) {
      socketRef.current?.send(
        JSON.stringify({
          type: 'undo',
          clientId: clientIdRef.current,
          connectionId: connectionIdRef.current,
        })
      );
    }
  };

  const handleClear = () => {
    if (!canEdit()) return;
    if (window.confirm("本当にキャンバス全体を消去しますか？")) {
      const socket = socketRef.current;
      if (!socket || !canEdit()) return;
      socket.send(
        JSON.stringify({
          type: 'clear',
          clientId: clientIdRef.current,
          connectionId: connectionIdRef.current,
        })
      );
      setElements([]);
    }
  };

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

  useEffect(() => {
    if (connectionStatus === 'connected' && canEdit()) {
      saveBoardToLocalStorage(elements);
    }
  }, [boardId, connectionStatus, elements]);

  return (
    <div className="whiteboard-wrapper">
      <div
        className={`connection-status ${connectionStatus}`}
        data-connection-state={connectionStatus}
        role="status"
        aria-live="polite"
      >
        {connectionStatusLabels[connectionStatus]}
      </div>
      {/* 閲覧者バナー */}
      {role === 'viewer' && (
        <div style={{
          position: 'absolute',
          bottom: '16px',
          left: '50%',
          transform: 'translateX(-50%)',
          background: 'rgba(124,58,237,0.92)',
          color: '#fff',
          padding: '8px 20px',
          borderRadius: '20px',
          fontSize: '0.85rem',
          fontWeight: '600',
          zIndex: 3000,
          pointerEvents: 'none',
          boxShadow: '0 4px 12px rgba(124,58,237,0.35)',
          letterSpacing: '0.02em',
        }}>
          👁 閲覧専用モード（描画はできません）
        </div>
      )}
      {role !== 'viewer' && (
        <>
          {/* 非表示時の再表示ボタン */}
          {!paletteVisible && (
            <button
              className="palette-toggle"
              onClick={() => { setPaletteVisible(true); savePaletteSettings(); }}
              title="ツールを表示"
              aria-label="ツールバーを表示"
            >
              表示
            </button>
          )}

          {/* ツールバー */}
          <div
            ref={toolbarRef}
            className="toolbar"
            data-settings-open={settingsOpen}
            aria-label="ホワイトボードツールバー"
            style={(() => {
              const pos = palettePosRef.current;
              const style: React.CSSProperties = {};
              if (!paletteVisible) {
                style.display = 'none';
              }
              if (isMobileToolbar) {
                style.left = '50%';
                style.top = 'auto';
                style.bottom = 'max(8px, env(safe-area-inset-bottom))';
                style.transform = `translate(calc(-50% + var(--toolbar-offset-x, ${mobilePaletteOffset.x}px)), var(--toolbar-offset-y, ${mobilePaletteOffset.y}px)) scale(${paletteScale})`;
                (style as React.CSSProperties & Record<string, string>)['--toolbar-offset-x'] = `${mobilePaletteOffset.x}px`;
                (style as React.CSSProperties & Record<string, string>)['--toolbar-offset-y'] = `${mobilePaletteOffset.y}px`;
              } else if (pos.left === null) {
                style.left = '50%';
                style.transform = `translateX(-50%) scale(${paletteScale})`;
                style.top = typeof pos.top === 'number' ? `${pos.top}px` : (pos.top as any);
              } else {
                style.left = typeof pos.left === 'number' ? `${pos.left}px` : (pos.left as any);
                style.top = typeof pos.top === 'number' ? `${pos.top}px` : (pos.top as any);
                style.transform = `translate(0,0) scale(${paletteScale})`;
              }
              // make toolbar appear above header/other UI
              style.zIndex = 2000;
              return style;
            })()}
            onPointerDown={(e) => { if (shouldStartDrag(e)) startPaletteDrag(e); }}
          >
            <div className="toolbar-primary">
              <div className="tool-group toolbar-utility" aria-label="ツールバー操作">
                <button
                  className={`tool-btn utility-btn ${isMovingMode ? 'active' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsMovingMode((m) => !m);
                  }}
                  title={isMovingMode ? '移動モード: ON（パレットをドラッグ可能）' : '移動モード: OFF（クリックしてON）'}
                  aria-label={isMovingMode ? 'ツールバーの移動をロック解除' : 'ツールバーの移動をロック'}
                  aria-pressed={isMovingMode}
                >
                  <span aria-hidden="true">{isMovingMode ? '🔓' : '🔒'}</span>
                </button>
                <button
                  className="tool-btn utility-btn"
                  onClick={() => { setPaletteVisible(false); savePaletteSettings(); }}
                  title="ツールを非表示"
                  aria-label="ツールバーを非表示"
                >
                  <span aria-hidden="true">×</span>
                </button>
              </div>

              <div className="divider" />

              <div className="tool-group toolbar-tools" aria-label="描画ツール">
                <button className={`tool-btn ${tool === 'pencil' ? 'active' : ''}`} onClick={() => setTool('pencil')} title="ペン" aria-label="ペン" aria-pressed={tool === 'pencil'}>
                  <span aria-hidden="true">✏️</span><span className="tool-label">ペン</span>
                </button>
                <button className={`tool-btn ${tool === 'eraser' ? 'active' : ''}`} onClick={() => setTool('eraser')} title="消しゴム" aria-label="消しゴム" aria-pressed={tool === 'eraser'}>
                  <span aria-hidden="true">🧽</span><span className="tool-label">消しゴム</span>
                </button>
                <button className={`tool-btn ${tool === 'text' ? 'active' : ''}`} onClick={() => setTool('text')} title="テキスト入力" aria-label="テキスト入力" aria-pressed={tool === 'text'}>
                  <span aria-hidden="true">🔤</span><span className="tool-label">テキスト</span>
                </button>
              </div>

              <button
                className={`tool-btn settings-toggle ${settingsOpen ? 'active' : ''}`}
                onClick={() => setSettingsOpen((open) => !open)}
                aria-label={settingsOpen ? '描画設定を閉じる' : '描画設定を開く'}
                aria-expanded={settingsOpen}
                title="描画設定"
              >
                <span aria-hidden="true">⚙</span><span className="tool-label">設定</span>
              </button>

              <div className="toolbar-actions">
                <button className="action-btn" onClick={handleUndo} title="元に戻す" aria-label="元に戻す" disabled={!canEdit()}>
                  <span aria-hidden="true">↩</span><span className="action-label">元に戻す</span>
                </button>
                <button className="clear-btn" onClick={handleClear} title="全消去" aria-label="全消去" disabled={!canEdit()}>
                  <span aria-hidden="true">⌫</span><span className="action-label">全消去</span>
                </button>
              </div>
            </div>

            <div className="toolbar-settings" aria-label="描画設定">
              {tool !== 'eraser' && (
                <div className="tool-group settings-group" aria-label="色">
                  <span className="settings-label">色</span>
                  {colors.map((c) => (
                    <button key={c} className={`color-btn ${color === c ? 'active' : ''}`} style={{ backgroundColor: c }} onClick={() => setColor(c)} aria-label={`色 ${c}`} aria-pressed={color === c} />
                  ))}
                </div>
              )}

              <div className="tool-group settings-group" aria-label={tool === 'text' ? '文字サイズ' : '線の太さ'}>
                <label className="settings-label" htmlFor="whiteboard-width">{tool === 'text' ? '文字サイズ' : '太さ'}</label>
                <input id="whiteboard-width" type="range" min="2" max="15" value={width} onChange={(e) => setWidth(parseInt(e.target.value, 10))} className="width-slider" aria-label={tool === 'text' ? '文字サイズ' : '線の太さ'} />
                <span className="width-label">{tool === 'text' ? `${width * 5}px` : `${width}px`}</span>
              </div>

              <div className="tool-group settings-group zoom-controls" aria-label="ツールバーサイズ">
                <button className="scale-btn" onClick={() => setPaletteScale((s) => Math.max(0.6, s - 0.1))} title="ツールバーを小さく" aria-label="ツールバーを縮小">−</button>
                <span className="scale-value">{Math.round(paletteScale * 100)}%</span>
                <button className="scale-btn" onClick={() => setPaletteScale((s) => Math.min(isMobileToolbar ? 1 : 1.6, s + 0.1))} title="ツールバーを大きく" aria-label="ツールバーを拡大">＋</button>
              </div>

              <button className="action-btn reset-btn" onClick={() => setPanOffset({ x: 0, y: 0 })} title="キャンバス位置をリセット" aria-label="キャンバス位置をリセット">
                <span aria-hidden="true">⌖</span><span className="action-label">位置リセット</span>
              </button>
            </div>
          </div>
        </>
      )}

      {/* キャンバス */}
      <canvas
        ref={canvasRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseOut={handleMouseUp}
        onContextMenu={(e) => e.preventDefault()}
        onWheel={handleWheel}
        onTouchStart={handleMouseDown}
        onTouchMove={handleMouseMove}
        onTouchEnd={handleMouseUp}
        onClick={handleCanvasClick}
        className="whiteboard-canvas"
      />

      {/* テキスト入力用オーバーレイ */}
      {textInput && (
        <div
          className="text-input-overlay"
          style={{
            left: `${textInput.x}px`,
            top: `${textInput.y}px`,
          }}
        >
          <input
            ref={inputRef}
            type="text"
            value={textValue}
            onChange={(e) => setTextValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitText();
              if (e.key === 'Escape') setTextInput(null);
            }}
            onBlur={submitText}
            autoFocus
            style={{
              color: color,
              fontSize: `${width * 5}px`,
            }}
          />
        </div>
      )}

      <style>{`
        .whiteboard-wrapper {
          width: 100%;
          height: 100%;
          display: flex;
          flex-direction: column;
          position: relative;
        }
        .connection-status {
          position: absolute;
          top: 12px;
          right: 16px;
          z-index: 3001;
          padding: 4px 10px;
          border-radius: 12px;
          background: #e2e8f0;
          color: #334155;
          font-size: 0.75rem;
          pointer-events: none;
        }
        .connection-status.connected {
          background: #dcfce7;
          color: #166534;
        }
        .connection-status.disconnected,
        .connection-status.reconnecting {
          background: #fee2e2;
          color: #991b1b;
        }
        .whiteboard-canvas {
          cursor: ${tool === 'text' ? 'text' : isPanning ? 'grabbing' : 'crosshair'};
          touch-action: none;
        }
        .toolbar {
          position: absolute;
          top: 20px;
          left: 50%;
          transform: translateX(-50%);
          display: flex;
          align-items: center;
          gap: 0.75rem;
          max-width: min(calc(100vw - 32px), 920px);
          padding: 8px 12px;
          border: 1px solid var(--color-border);
          border-radius: var(--radius-lg);
          background: rgb(255 255 255 / 96%);
          box-shadow: var(--shadow-md);
          backdrop-filter: blur(12px);
          z-index: 2000;
          justify-content: center;
          touch-action: none;
        }
        .toolbar-primary,
        .toolbar-settings,
        .toolbar-actions {
          display: flex;
          align-items: center;
        }
        .toolbar-primary {
          gap: 8px;
          flex: 0 0 auto;
        }
        .toolbar-settings {
          gap: 10px;
          flex-wrap: wrap;
        }
        .tool-group {
          display: flex;
          align-items: center;
          gap: 4px;
        }
        .toolbar-tools,
        .toolbar-utility,
        .toolbar-actions {
          flex: 0 0 auto;
        }
        .toolbar-actions {
          gap: 4px;
        }
        .tool-btn {
          background: transparent;
          border: none;
          min-width: 40px;
          min-height: 40px;
          padding: 6px 8px;
          border-radius: var(--radius-sm);
          color: var(--color-text-primary);
          font-size: 1rem;
          cursor: pointer;
          transition: background-color var(--transition-fast), border-color var(--transition-fast), color var(--transition-fast), transform var(--transition-fast);
        }
        .tool-btn:hover {
          background: var(--color-primary-light);
          color: var(--color-primary);
        }
        .tool-btn.active {
          background: var(--color-primary-light);
          color: var(--color-primary);
          box-shadow: inset 0 0 0 1px var(--color-primary);
        }
        .tool-label,
        .action-label {
          margin-left: 4px;
          font-size: 0.78rem;
          font-weight: 600;
          white-space: nowrap;
        }
        .color-btn {
          width: 28px;
          height: 28px;
          min-width: 28px;
          min-height: 28px;
          border-radius: 50%;
          border: 2px solid var(--color-surface);
          box-shadow: 0 0 0 1px var(--color-border);
          cursor: pointer;
          transition: transform var(--transition-fast), box-shadow var(--transition-fast);
        }
        .color-btn:hover {
          transform: scale(1.08);
        }
        .color-btn.active {
          box-shadow: 0 0 0 2px var(--color-primary);
          transform: scale(1.08);
        }
        .divider {
          width: 1px;
          height: 28px;
          background: var(--color-border);
        }
        .settings-group {
          min-height: 40px;
          padding: 4px 8px;
          border: 1px solid var(--color-border);
          border-radius: var(--radius-sm);
          background: var(--color-background);
        }
        .settings-label,
        .scale-value {
          color: var(--color-text-secondary);
          font-size: 0.72rem;
          font-weight: 600;
          white-space: nowrap;
        }
        .width-slider {
          width: 86px;
          cursor: pointer;
          accent-color: var(--color-primary);
        }
        .width-label {
          min-width: 34px;
          color: var(--color-text-secondary);
          font-size: 0.75rem;
          text-align: center;
        }
        .action-btn {
          min-height: 40px;
          padding: 6px 10px;
          border: 1px solid var(--color-border);
          border-radius: var(--radius-sm);
          background: var(--color-surface);
          color: var(--color-text-primary);
          font-size: 0.78rem;
          cursor: pointer;
          transition: background-color var(--transition-fast), border-color var(--transition-fast);
        }
        .action-btn:hover {
          border-color: var(--color-primary);
          background: var(--color-primary-light);
        }
        .action-btn:disabled {
          opacity: 0.6;
          cursor: not-allowed;
        }
        .clear-btn {
          min-height: 40px;
          padding: 6px 10px;
          border: 1px solid var(--color-danger);
          border-radius: var(--radius-sm);
          background: var(--color-danger);
          color: var(--color-surface);
          font-size: 0.78rem;
          cursor: pointer;
          transition: background-color var(--transition-fast), border-color var(--transition-fast);
        }
        .clear-btn:hover {
          background: #c84d4d;
          border-color: #c84d4d;
        }
        .clear-btn:disabled { opacity: 0.6; cursor: not-allowed; }
        .text-input-overlay {
          position: absolute;
          z-index: 50;
          transform: translateY(-50%);
        }
        .text-input-overlay input {
          background: transparent;
          border: 1px dashed #94a3b8;
          outline: none;
          padding: 2px 4px;
          font-family: sans-serif;
        }
        .palette-toggle {
          position: absolute;
          right: 16px;
          top: 16px;
          z-index: 2100;
          min-height: 40px;
          padding: 6px 12px;
          border: 1px solid var(--color-primary);
          border-radius: var(--radius-sm);
          background: var(--color-surface);
          color: var(--color-primary);
          font-weight: 700;
          cursor: pointer;
        }
        .scale-btn {
          min-width: 32px;
          min-height: 32px;
          border: 1px solid var(--color-border);
          border-radius: 6px;
          background: var(--color-surface);
          color: var(--color-text-primary);
          font-size: 1rem;
          font-weight: 700;
          line-height: 1;
          touch-action: manipulation;
        }
        .scale-btn:hover {
          border-color: var(--color-primary);
          background: var(--color-primary-light);
        }
        .tool-btn, .action-btn, .clear-btn, .color-btn, .scale-btn {
          touch-action: manipulation;
        }
        .toolbar-settings {
          display: flex;
        }
        .toolbar[data-settings-open="false"] .toolbar-settings {
          display: none;
        }

        @media (max-width: 900px) {
          .toolbar {
            max-width: calc(100vw - 16px);
          }
          .tool-label,
          .action-label {
            display: none;
          }
        }

        @media (max-width: 600px) {
          .toolbar {
            position: fixed;
            top: auto !important;
            bottom: max(8px, env(safe-area-inset-bottom));
            width: calc(100vw - 16px);
            max-width: none;
            flex-direction: column-reverse;
            align-items: stretch;
            gap: 6px;
            padding: 8px;
            border-radius: var(--radius-md);
            transform: translate(calc(-50% + var(--toolbar-offset-x, 0px)), var(--toolbar-offset-y, 0px)) scale(var(--toolbar-scale, 1));
          }
          .toolbar-primary {
            width: 100%;
            overflow-x: auto;
            justify-content: flex-start;
            scrollbar-width: none;
          }
          .toolbar-primary::-webkit-scrollbar { display: none; }
          .toolbar-settings {
            display: none;
            width: 100%;
            padding: 6px;
            border: 1px solid var(--color-border);
            border-radius: var(--radius-sm);
            background: var(--color-background);
          }
          .toolbar[data-settings-open="true"] .toolbar-settings {
            display: flex;
          }
          .toolbar[data-settings-open="true"] .toolbar-settings {
            justify-content: center;
          }
          .settings-group {
            flex: 1 1 auto;
            justify-content: center;
          }
          .toolbar-actions { margin-left: auto; }
          .toolbar-tools { flex: 0 0 auto; }
          .divider { height: 24px; }
          .palette-toggle {
            right: 8px;
            top: 8px;
          }
        }
      `}</style>
    </div>
  );
};

export default Whiteboard;
