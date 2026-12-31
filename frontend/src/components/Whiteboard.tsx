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
type InteractionMode = 'idle' | 'drawing' | 'mouse-panning' | 'touch-panning' | 'blocked';

interface ActivePointer {
  pointerId: number;
  pointerType: string;
  clientX: number;
  clientY: number;
}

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
  const [isPanning, setIsPanning] = useState(false);
  const currentLineId = useRef<string | null>(null);
  const lastPos = useRef<Point>({ x: 0, y: 0 });
  const interactionModeRef = useRef<InteractionMode>('idle');
  const activePointersRef = useRef<ActivePointer[]>([]);
  const activePointerIdRef = useRef<number | null>(null);
  const endedPointerIdsRef = useRef(new Set<number>());
  const touchPanStartRef = useRef<Point>({ x: 0, y: 0 });
  const touchPanOffsetRef = useRef({ x: 0, y: 0 });
  const touchPanPointerIdsRef = useRef<[number, number] | null>(null);
  const panStartPointer = useRef<Point>({ x: 0, y: 0 });
  const currentUndoId = useRef<string | null>(null);
  const suppressNextCanvasClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);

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
  // Desktop position is stored from the viewport's bottom edge so a resize does
  // not move a user-placed toolbar relative to the bottom action area.
  const palettePosRef = useRef<{ bottom: number; left: number | null }>({ bottom: 16, left: null });
  const [palettePositionVersion, setPalettePositionVersion] = useState(0);
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef<{ x: number; y: number; startLeft: number | null; startTop: number; pointerId?: number } | null>(null);
  const capturedElementRef = useRef<Element | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const settingsPanelRef = useRef<HTMLDivElement>(null);

  const getMobileViewportSize = () => ({
    width: window.visualViewport?.width ?? window.innerWidth,
    height: window.visualViewport?.height ?? window.innerHeight,
  });

  const clampDesktopPalettePosition = (position: { bottom: number; left: number | null }) => {
    const toolbar = toolbarRef.current;
    if (!toolbar || toolbar.getClientRects().length === 0) return position;

    const rect = toolbar.getBoundingClientRect();
    const viewport = getMobileViewportSize();
    const maxLeft = Math.max(MOBILE_TOOLBAR_MARGIN, viewport.width - MOBILE_TOOLBAR_MARGIN - rect.width);
    const maxBottom = Math.max(MOBILE_TOOLBAR_MARGIN, viewport.height - MOBILE_TOOLBAR_MARGIN - rect.height);
    const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
    return {
      left: position.left === null ? null : clamp(position.left, MOBILE_TOOLBAR_MARGIN, maxLeft),
      bottom: clamp(position.bottom, MOBILE_TOOLBAR_MARGIN, maxBottom),
    };
  };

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
    };
    updateViewport();
    mediaQuery.addEventListener('change', updateViewport);
    return () => mediaQuery.removeEventListener('change', updateViewport);
  }, []);

  useEffect(() => {
    const clampAfterResize = () => {
      window.requestAnimationFrame(() => {
        if (mobileToolbarRef.current) {
          const clamped = clampMobilePaletteOffset(mobilePaletteOffsetRef.current);
          writeMobilePaletteOffset(clamped);
          if (clamped.x !== mobilePaletteOffsetRef.current.x || clamped.y !== mobilePaletteOffsetRef.current.y) {
            mobilePaletteOffsetRef.current = clamped;
            setMobilePaletteOffset(clamped);
          }
          if (paletteScale > 1) setPaletteScale(1);
          return;
        }

        const toolbar = toolbarRef.current;
        if (toolbar && paletteScale > 0) {
          const viewport = getMobileViewportSize();
          const unscaledWidth = toolbar.getBoundingClientRect().width / paletteScale;
          const maxScale = Math.min(1.6, (viewport.width - MOBILE_TOOLBAR_MARGIN * 2) / unscaledWidth);
          if (Number.isFinite(maxScale) && paletteScale > maxScale) {
            setPaletteScale(Math.max(0.6, maxScale));
            return;
          }
        }

        const clamped = clampDesktopPalettePosition(palettePosRef.current);
        if (clamped.bottom !== palettePosRef.current.bottom || clamped.left !== palettePosRef.current.left) {
          palettePosRef.current = clamped;
          setPalettePositionVersion((version) => version + 1);
        }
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

  useEffect(() => {
    const updateSettingsPanelPosition = () => {
      window.requestAnimationFrame(() => {
        const panel = settingsPanelRef.current;
        const toolbar = toolbarRef.current;
        if (!panel || !toolbar || panel.getClientRects().length === 0) return;

        const viewport = getMobileViewportSize();
        const toolbarRect = toolbar.getBoundingClientRect();
        const gap = 8;
        const scale = paletteScale > 0 ? paletteScale : 1;

        const spaceAbove = Math.max(0, toolbarRect.top - MOBILE_TOOLBAR_MARGIN - gap);
        const spaceBelow = Math.max(0, viewport.height - toolbarRect.bottom - MOBILE_TOOLBAR_MARGIN - gap);
        const naturalHeight = panel.scrollHeight * scale;
        const placeBelow = naturalHeight > spaceAbove && spaceBelow > spaceAbove;
        const availableSpace = placeBelow ? spaceBelow : spaceAbove;
        const maxHeight = Math.max(48, Math.floor(availableSpace / scale));

        panel.dataset.placement = placeBelow ? 'bottom' : 'top';
        toolbar.style.setProperty('--settings-max-height', `${maxHeight}px`);

        const panelRect = panel.getBoundingClientRect();
        const currentShift = parseFloat(toolbar.style.getPropertyValue('--settings-offset-x')) || 0;
        const unshiftedLeft = panelRect.left - currentShift;
        const unshiftedRight = panelRect.right - currentShift;
        const shift = unshiftedLeft < MOBILE_TOOLBAR_MARGIN
          ? MOBILE_TOOLBAR_MARGIN - unshiftedLeft
          : unshiftedRight > viewport.width - MOBILE_TOOLBAR_MARGIN
            ? viewport.width - MOBILE_TOOLBAR_MARGIN - unshiftedRight
            : 0;
        toolbar.style.setProperty('--settings-offset-x', `${shift}px`);
      });
    };

    window.addEventListener('resize', updateSettingsPanelPosition);
    window.visualViewport?.addEventListener('resize', updateSettingsPanelPosition);
    updateSettingsPanelPosition();
    return () => {
      window.removeEventListener('resize', updateSettingsPanelPosition);
      window.visualViewport?.removeEventListener('resize', updateSettingsPanelPosition);
    };
  }, [isMobileToolbar, paletteScale, mobilePaletteOffset, settingsOpen, palettePositionVersion, tool]);

  const startPaletteDrag = (e: React.PointerEvent) => {
    const clientX = e.clientX;
    const clientY = e.clientY;
    isDraggingRef.current = true;
    const isMobile = mobileToolbarRef.current;
    const toolbarRect = toolbarRef.current?.getBoundingClientRect();
    const viewport = getMobileViewportSize();
    dragStartRef.current = {
      x: clientX,
      y: clientY,
      startLeft: isMobile
        ? mobilePaletteOffsetRef.current.x
        : (toolbarRect?.left ?? viewport.width / 2),
      startTop: isMobile
        ? mobilePaletteOffsetRef.current.y
        : (toolbarRect ? viewport.height - toolbarRect.bottom : palettePosRef.current.bottom),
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
    const newBottom = Math.max(MOBILE_TOOLBAR_MARGIN, dragStartRef.current.startTop - dy);
    // Reactの再レンダリングを回避するため、DOMを直接操作して追従させる
    if (toolbarRef.current) {
      toolbarRef.current.style.left = `${newLeft}px`;
      toolbarRef.current.style.top = 'auto';
      toolbarRef.current.style.bottom = `${newBottom}px`;
      toolbarRef.current.style.transform = `scale(${paletteScale})`;
      toolbarRef.current.style.transformOrigin = 'left bottom';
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
    let finalBottom: number = palettePosRef.current.bottom;
    
    if (toolbarRef.current) {
      const pl = parseFloat(toolbarRef.current.style.left || '0');
      const pb = parseFloat(toolbarRef.current.style.bottom || '0');
      finalLeft = isNaN(pl) ? finalLeft : pl;
      finalBottom = isNaN(pb) ? finalBottom : pb;
    } else if (e && dragStart) {
      const dx = e.clientX - dragStart.x;
      const dy = e.clientY - dragStart.y;
      finalLeft = (dragStart.startLeft ?? window.innerWidth / 2) + dx;
      finalBottom = Math.max(MOBILE_TOOLBAR_MARGIN, dragStart.startTop - dy);
    }

    // commit position
    palettePosRef.current = clampDesktopPalettePosition({ bottom: finalBottom, left: finalLeft });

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
    setPalettePositionVersion((version) => version + 1);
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
        if (d.pos && typeof d.pos.bottom === 'number') {
          palettePosRef.current = { bottom: d.pos.bottom, left: d.pos.left ?? null };
        } else if (d.pos && typeof d.pos.top === 'number') {
          // Migrate the former top-based desktop position once, preserving the
          // user's visible location as closely as the current toolbar height allows.
          const toolbarHeight = toolbarRef.current?.getBoundingClientRect().height ?? 64;
          palettePosRef.current = {
            bottom: Math.max(MOBILE_TOOLBAR_MARGIN, window.innerHeight - d.pos.top - toolbarHeight),
            left: d.pos.left ?? null,
          };
        }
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
    activePointersRef.current = [];
    endedPointerIdsRef.current.clear();
    activePointerIdRef.current = null;
    interactionModeRef.current = 'idle';
    touchPanPointerIdsRef.current = null;
    if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current);
    suppressNextCanvasClickRef.current = false;
    setIsPanning(false);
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
        setIsPanning(false);
        activePointersRef.current = [];
        endedPointerIdsRef.current.clear();
        activePointerIdRef.current = null;
        interactionModeRef.current = 'idle';
        touchPanPointerIdsRef.current = null;
        if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current);
        suppressNextCanvasClickRef.current = false;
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

  useEffect(() => () => {
    // アンマウント時はcaptureと操作状態を残さない。
    activePointersRef.current = [];
    endedPointerIdsRef.current.clear();
    activePointerIdRef.current = null;
    interactionModeRef.current = 'idle';
    touchPanPointerIdsRef.current = null;
    if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current);
    suppressNextCanvasClickRef.current = false;
    currentStrokeRef.current = null;
    currentStrokePointsRef.current = [];
  }, []);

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

  // 4. Pointer Eventsによるマウス・タッチ操作
  const setInteractionMode = (mode: InteractionMode) => {
    interactionModeRef.current = mode;
    setIsPanning(mode === 'mouse-panning' || mode === 'touch-panning');
  };

  const updatePanOffset = (next: { x: number; y: number }) => {
    panOffsetRef.current = next;
    setPanOffset(next);
  };

  const updateActivePointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const next = {
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      clientX: e.clientX,
      clientY: e.clientY,
    };
    const index = activePointersRef.current.findIndex((pointer) => pointer.pointerId === e.pointerId);
    if (index === -1) {
      activePointersRef.current = [...activePointersRef.current, next];
    } else {
      const pointers = [...activePointersRef.current];
      pointers[index] = next;
      activePointersRef.current = pointers;
    }
  };

  const capturePointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // The pointer may already have left the document.
    }
  };

  const releasePointer = (pointerId: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    } catch {
      // Capture may already have been released by the browser.
    }
  };

  const getTouchPointers = () => activePointersRef.current.filter((pointer) => pointer.pointerType === 'touch');

  const suppressNextCanvasClick = () => {
    suppressNextCanvasClickRef.current = true;
    if (suppressClickTimerRef.current !== null) window.clearTimeout(suppressClickTimerRef.current);
    suppressClickTimerRef.current = window.setTimeout(() => {
      suppressNextCanvasClickRef.current = false;
      suppressClickTimerRef.current = null;
    }, 500);
  };

  const getTouchMidpoint = (pointers: ActivePointer[]): Point => {
    if (pointers.length < 2) return { x: 0, y: 0 };
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: (pointers[0].clientX + pointers[1].clientX) / 2 - rect.left,
      y: (pointers[0].clientY + pointers[1].clientY) / 2 - rect.top,
    };
  };

  const getTouchPanMidpoint = (): Point | null => {
    const ids = touchPanPointerIdsRef.current;
    if (!ids) return null;
    const pointers = ids.map((id) => activePointersRef.current.find((pointer) => pointer.pointerId === id));
    if (!pointers[0] || !pointers[1]) return null;
    return getTouchMidpoint([pointers[0], pointers[1]]);
  };

  const commitCurrentStroke = () => {
    const stroke = currentStrokeRef.current;
    if (!stroke) return;
    const socket = socketRef.current;
    if (canEdit() && socket) {
      if (stroke.points.length === 1) {
        const point = stroke.points[0];
        socket.send(JSON.stringify({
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
        }));
      }
      setElements((prev) => [...prev, stroke]);
    }
    currentStrokeRef.current = null;
    currentStrokePointsRef.current = [];
    currentLineId.current = null;
    currentUndoId.current = null;
  };

  const stopCurrentInteraction = () => {
    if (interactionModeRef.current === 'drawing') commitCurrentStroke();
    setInteractionMode('idle');
    activePointerIdRef.current = null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (textInput) return;
    endedPointerIdsRef.current.delete(e.pointerId);
    updateActivePointer(e);
    const touchPointers = getTouchPointers();

    // A blocked touch sequence must not be reinterpreted as a mouse/pen action.
    if (interactionModeRef.current === 'blocked') {
      capturePointer(e);
      return;
    }

    if (e.pointerType === 'touch') {
      if (touchPointers.length >= 3) {
        stopCurrentInteraction();
        setInteractionMode('blocked');
        suppressNextCanvasClick();
        capturePointer(e);
        return;
      }
      if (touchPointers.length === 2) {
        if (interactionModeRef.current === 'drawing') commitCurrentStroke();
        setInteractionMode('touch-panning');
        activePointerIdRef.current = null;
        touchPanPointerIdsRef.current = [touchPointers[0].pointerId, touchPointers[1].pointerId];
        touchPanStartRef.current = getTouchMidpoint(touchPointers);
        touchPanOffsetRef.current = { ...panOffsetRef.current };
        suppressNextCanvasClick();
        capturePointer(e);
        return;
      }
      if (tool === 'text' || !canEdit()) return;
    } else {
      const isPan = e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey);
      if (isPan) {
        e.preventDefault();
        setInteractionMode('mouse-panning');
        activePointerIdRef.current = e.pointerId;
        panStartPointer.current = getClientCoordinates(e);
        touchPanOffsetRef.current = { ...panOffsetRef.current };
        suppressNextCanvasClick();
        capturePointer(e);
        return;
      }
      if (e.button !== 0 || role === 'viewer' || tool === 'text' || !canEdit()) return;
    }

    if (role === 'viewer' || !canEdit()) return;
    setInteractionMode('drawing');
    activePointerIdRef.current = e.pointerId;
    capturePointer(e);
    const worldPos = getWorldCoordinates(e);
    lastPos.current = worldPos;
    const id = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const undoId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    currentLineId.current = id;
    currentUndoId.current = undoId;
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
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (suppressNextCanvasClickRef.current) {
      suppressNextCanvasClickRef.current = false;
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      return;
    }
    if (tool !== 'text' || textInput || role === 'viewer' || !canEdit()) return;
    const pos = getClientCoordinates(e);
    const worldPos = getWorldCoordinates(e);
    setTextInput({ x: pos.x, y: pos.y, worldX: worldPos.x, worldY: worldPos.y });
    setTextValue('');
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!activePointersRef.current.some((pointer) => pointer.pointerId === e.pointerId)) return;
    updateActivePointer(e);
    const touchPointers = getTouchPointers();
    if (interactionModeRef.current === 'blocked') return;

    if (interactionModeRef.current === 'touch-panning') {
      if (touchPointers.length !== 2) return;
      const mid = getTouchPanMidpoint();
      if (!mid) return;
      updatePanOffset({
        x: touchPanOffsetRef.current.x + mid.x - touchPanStartRef.current.x,
        y: touchPanOffsetRef.current.y + mid.y - touchPanStartRef.current.y,
      });
      return;
    }

    if (interactionModeRef.current === 'mouse-panning') {
      if (activePointerIdRef.current !== e.pointerId) return;
      const current = getClientCoordinates(e);
      updatePanOffset({
        x: touchPanOffsetRef.current.x + current.x - panStartPointer.current.x,
        y: touchPanOffsetRef.current.y + current.y - panStartPointer.current.y,
      });
      return;
    }

    if (interactionModeRef.current !== 'drawing' || activePointerIdRef.current !== e.pointerId) return;
    if (!canEdit()) {
      stopCurrentInteraction();
      return;
    }
    const worldPos = getWorldCoordinates(e);
    const lineId = currentLineId.current;
    if (!lineId) return;
    const strokeColor = tool === 'eraser' ? '#ffffff' : color;
    const strokeWidth = tool === 'eraser' ? width * 4 : width;
    const undoId = currentUndoId.current || lineId;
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
    if (canEdit()) {
      socketRef.current?.send(JSON.stringify({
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
      }));
    }
    lastPos.current = worldPos;
  };

  const finishPointer = (pointerId: number) => {
    if (endedPointerIdsRef.current.has(pointerId)) return;
    endedPointerIdsRef.current.add(pointerId);
    const pointer = activePointersRef.current.find((item) => item.pointerId === pointerId);
    activePointersRef.current = activePointersRef.current.filter((item) => item.pointerId !== pointerId);
    releasePointer(pointerId);

    if (interactionModeRef.current === 'drawing' && activePointerIdRef.current === pointerId) {
      commitCurrentStroke();
      setInteractionMode('idle');
      activePointerIdRef.current = null;
    } else if (interactionModeRef.current === 'mouse-panning' && activePointerIdRef.current === pointerId) {
      setInteractionMode('idle');
      activePointerIdRef.current = null;
    } else if (interactionModeRef.current === 'touch-panning' || interactionModeRef.current === 'blocked') {
      if (getTouchPointers().length > 0 || pointer?.pointerType === 'touch') {
        setInteractionMode(getTouchPointers().length > 0 ? 'blocked' : 'idle');
      } else {
        setInteractionMode('idle');
      }
      if (getTouchPointers().length === 0) touchPanPointerIdsRef.current = null;
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => finishPointer(e.pointerId);
  const handlePointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => finishPointer(e.pointerId);
  const handleLostPointerCapture = (e: React.PointerEvent<HTMLCanvasElement>) => finishPointer(e.pointerId);

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    updatePanOffset({
      x: panOffsetRef.current.x - e.deltaX,
      y: panOffsetRef.current.y - e.deltaY,
    });
  };

  // 5. 座標計算ヘルパー
  const getClientCoordinates = (e: { clientX: number; clientY: number }) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();

    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const getWorldCoordinates = (e: { clientX: number; clientY: number }) => {
    const clientPos = getClientCoordinates(e);
    return {
      x: clientPos.x - panOffsetRef.current.x,
      y: clientPos.y - panOffsetRef.current.y,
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
                style.transformOrigin = 'center bottom';
                (style as React.CSSProperties & Record<string, string>)['--toolbar-offset-x'] = `${mobilePaletteOffset.x}px`;
                (style as React.CSSProperties & Record<string, string>)['--toolbar-offset-y'] = `${mobilePaletteOffset.y}px`;
              } else if (pos.left === null) {
                style.left = '50%';
                style.top = 'auto';
                style.bottom = `${pos.bottom}px`;
                style.transform = `translateX(-50%) scale(${paletteScale})`;
                style.transformOrigin = 'center bottom';
              } else {
                style.left = typeof pos.left === 'number' ? `${pos.left}px` : (pos.left as any);
                style.top = 'auto';
                style.bottom = `${pos.bottom}px`;
                style.transform = `scale(${paletteScale})`;
                style.transformOrigin = 'left bottom';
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

            <div ref={settingsPanelRef} className="toolbar-settings" aria-label="描画設定">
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

              <button className="action-btn reset-btn" onClick={() => updatePanOffset({ x: 0, y: 0 })} title="キャンバス位置をリセット" aria-label="キャンバス位置をリセット">
                <span aria-hidden="true">⌖</span><span className="action-label">位置リセット</span>
              </button>
            </div>
          </div>
        </>
      )}

      {/* キャンバス */}
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handleLostPointerCapture}
        onContextMenu={(e) => e.preventDefault()}
        onWheel={handleWheel}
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
          top: var(--space-3);
          right: var(--space-4);
          z-index: 3001;
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: var(--space-1) var(--space-3);
          border: 1px solid var(--color-border);
          border-radius: 999px;
          background: var(--color-background);
          color: var(--color-text-secondary);
          box-shadow: var(--shadow-sm);
          font-size: 0.75rem;
          font-weight: 600;
          line-height: 1.4;
          pointer-events: none;
        }
        .connection-status::before {
          content: '';
          width: 7px;
          height: 7px;
          flex: 0 0 auto;
          border-radius: 50%;
          background: var(--color-text-secondary);
        }
        .connection-status.connected {
          border-color: #b8d7c0;
          background: var(--color-primary-light);
          color: #356044;
        }
        .connection-status.connected::before {
          background: var(--color-primary);
        }
        .connection-status.disconnected,
        .connection-status.reconnecting {
          border-color: rgb(220 91 91 / 35%);
          background: rgb(220 91 91 / 10%);
          color: #a63a3a;
        }
        .connection-status.disconnected::before,
        .connection-status.reconnecting::before {
          background: var(--color-danger);
        }
        .whiteboard-canvas {
          display: block;
          width: 100%;
          height: 100%;
          background-color: var(--color-surface);
          box-shadow: inset 0 0 0 1px var(--color-border);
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
            justify-content: flex-start;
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

        /* The primary toolbar is always a single bottom-docked row. Settings
           live outside its flow so opening them never changes the row height. */
        .toolbar {
          position: fixed;
          top: auto;
          bottom: max(16px, env(safe-area-inset-bottom));
          display: block;
          width: min(max-content, calc(100vw - 16px));
          max-width: calc(100vw - 16px);
          padding: 8px 12px;
          transform-origin: center bottom;
        }
        .toolbar-primary {
          display: flex;
          width: max-content;
          max-width: 100%;
          flex-wrap: nowrap;
          overflow-x: auto;
          scrollbar-width: none;
        }
        .toolbar-primary::-webkit-scrollbar,
        .toolbar-settings::-webkit-scrollbar { display: none; }
        .toolbar-primary > *,
        .toolbar-settings > * {
          flex: 0 0 auto;
        }
        .toolbar-settings {
          position: absolute;
          top: auto;
          left: 50%;
          bottom: calc(100% + 8px);
          display: flex;
          width: max-content;
          max-width: calc(100vw - 16px);
          max-height: calc(100vh - 96px);
          max-height: var(--settings-max-height, calc(100dvh - 96px));
          overflow-x: auto;
          overflow-y: auto;
          overscroll-behavior: contain;
          touch-action: pan-x pan-y;
          justify-content: flex-start;
          flex-wrap: nowrap;
          padding: 6px;
          border: 1px solid var(--color-border);
          border-radius: var(--radius-md);
          background: rgb(255 255 255 / 96%);
          box-shadow: var(--shadow-md);
          transform: translateX(calc(-50% + var(--settings-offset-x, 0px)));
          scrollbar-width: none;
        }
        .toolbar-settings[data-placement="bottom"] {
          top: calc(100% + 8px);
          bottom: auto;
        }
        .toolbar[data-settings-open="false"] .toolbar-settings { display: none; }
        .settings-group { flex: 0 0 auto; }
        .palette-toggle {
          position: fixed;
          top: auto;
          right: auto;
          left: 50%;
          bottom: max(16px, env(safe-area-inset-bottom));
          transform: translateX(-50%);
        }

        @media (max-width: 600px) {
          .connection-status {
            top: var(--space-2);
            right: var(--space-2);
            padding: var(--space-1) var(--space-2);
            font-size: 0.72rem;
          }
          .toolbar {
            width: calc(100vw - 16px);
            max-width: calc(100vw - 16px);
            bottom: max(8px, env(safe-area-inset-bottom));
            padding: 8px;
          }
          .toolbar-primary {
            width: 100%;
            justify-content: flex-start;
          }
          .toolbar-settings {
            max-width: calc(100vw - 16px);
          }
          .palette-toggle {
            bottom: max(8px, env(safe-area-inset-bottom));
          }
        }
      `}</style>
    </div>
  );
};

export default Whiteboard;
