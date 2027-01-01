export interface Point {
  x: number;
  y: number;
}

export interface LineElement {
  id: string;
  type: 'line';
  undoOwner: string;
  undoId: string;
  points: Point[];
  color: string;
  width: number;
}

export interface TextElement {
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

export type BoardElement = LineElement | TextElement;

export type Tool = 'pencil' | 'eraser' | 'text';
export type ConnectionStatus = 'connecting' | 'syncing' | 'connected' | 'disconnected' | 'reconnecting';
export type InteractionMode = 'idle' | 'drawing' | 'mouse-panning' | 'touch-panning' | 'blocked';

export interface ActivePointer {
  pointerId: number;
  pointerType: string;
  clientX: number;
  clientY: number;
}

export const colors = ['#000000', '#eb4d4b', '#6ab04c', '#22a6b3', '#be2edd', '#f0932b'];
export const MOBILE_TOOLBAR_BREAKPOINT = 600;
export const MOBILE_TOOLBAR_MARGIN = 12;
export const connectionStatusLabels: Record<ConnectionStatus, string> = {
  connecting: '接続中',
  syncing: '同期中',
  connected: '接続済み',
  disconnected: '切断',
  reconnecting: '再接続中',
};

export interface WhiteboardProps {
  boardId: string;
  guestId: string;
  accessToken?: string;
  onRoleUpdate?: (role: 'editor' | 'viewer') => void;
  onConnectionStatusChange?: (status: ConnectionStatus) => void;
}
