import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type Tool,
  MOBILE_TOOLBAR_BREAKPOINT,
  MOBILE_TOOLBAR_MARGIN,
} from '../types/whiteboard';

const PALETTE_KEY = 'sharedwhiteboard_palette_v1';

const getMobileViewportSize = () => ({
  width: window.visualViewport?.width ?? window.innerWidth,
  height: window.visualViewport?.height ?? window.innerHeight,
});

export const useWhiteboardToolbar = (tool: Tool) => {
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

  // persist palette settings
  const savePaletteSettings = useCallback(() => {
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
  }, [paletteVisible, paletteScale, isMovingMode]);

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

  const dragHandlersRef = useRef({ onPalettePointerMove, endPaletteDrag });
  dragHandlersRef.current = { onPalettePointerMove, endPaletteDrag };

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => dragHandlersRef.current.onPalettePointerMove(e);
    const handlePointerEnd = (e: PointerEvent) => dragHandlersRef.current.endPaletteDrag(e);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerEnd);
    window.addEventListener('pointercancel', handlePointerEnd);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerEnd);
      window.removeEventListener('pointercancel', handlePointerEnd);
    };
  }, []);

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
  useEffect(() => savePaletteSettings(), [paletteVisible, paletteScale, isMovingMode, mobilePaletteOffset, savePaletteSettings]);

  const showPalette = useCallback(() => {
    setPaletteVisible(true);
    savePaletteSettings();
  }, [savePaletteSettings]);

  const hidePalette = useCallback(() => {
    setPaletteVisible(false);
    savePaletteSettings();
  }, [savePaletteSettings]);

  const toggleMovingMode = useCallback(() => {
    setIsMovingMode((m) => !m);
  }, []);

  const toggleSettings = useCallback(() => {
    setSettingsOpen((open) => !open);
  }, []);

  const decreaseScale = useCallback(() => {
    setPaletteScale((s) => Math.max(0.6, s - 0.1));
  }, []);

  const increaseScale = useCallback(() => {
    setPaletteScale((s) => Math.min(isMobileToolbar ? 1 : 1.6, s + 0.1));
  }, [isMobileToolbar]);

  const handleToolbarPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (shouldStartDrag(e)) startPaletteDrag(e);
  };

  return {
    toolbarRef,
    settingsPanelRef,
    paletteVisible,
    palettePos: palettePosRef.current,
    paletteScale,
    isMobileToolbar,
    mobilePaletteOffset,
    isMovingMode,
    settingsOpen,
    showPalette,
    hidePalette,
    toggleMovingMode,
    toggleSettings,
    decreaseScale,
    increaseScale,
    handleToolbarPointerDown,
  };
};
