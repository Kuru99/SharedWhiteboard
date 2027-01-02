export type BoardVisibility = 'public' | 'private'

const GUEST_ID_KEY = 'sharedwhiteboard_guest_id'
const GUEST_TOKEN_KEY = 'sharedwhiteboard_guest_token'
const OWNER_TOKEN_PREFIX = 'sharedwhiteboard_owner_token_'

// ゲストIDをlocalStorageで管理（サーバー発行IDがあればそれを保持）
export function getOrCreateGuestId(): string {
  let id = localStorage.getItem(GUEST_ID_KEY)
  if (!id) {
    id = `guest-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`
    localStorage.setItem(GUEST_ID_KEY, id)
  }
  return id
}

export function getGuestToken(): string {
  return localStorage.getItem(GUEST_TOKEN_KEY) || ''
}

export function setGuestIdentity(guestId?: string, guestToken?: string): void {
  if (typeof guestId === 'string' && guestId.trim() !== '') {
    localStorage.setItem(GUEST_ID_KEY, guestId)
  }
  if (typeof guestToken === 'string' && guestToken !== '') {
    localStorage.setItem(GUEST_TOKEN_KEY, guestToken)
  }
}

export function getOwnerToken(boardId: string): string {
  return localStorage.getItem(`${OWNER_TOKEN_PREFIX}${boardId}`) || ''
}

export function getOwnerTokens(): Record<string, string> {
  const tokens: Record<string, string> = {}
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i)
    if (!key || !key.startsWith(OWNER_TOKEN_PREFIX)) continue
    const boardId = key.slice(OWNER_TOKEN_PREFIX.length)
    const token = localStorage.getItem(key)
    if (boardId && token) {
      tokens[boardId] = token
    }
  }
  return tokens
}

// アクセストークン管理（ボードIDごと）
export function getAccessToken(boardId: string): string {
  return sessionStorage.getItem(`board_token_${boardId}`) || ''
}

export function setAccessToken(boardId: string, token: string): void {
  sessionStorage.setItem(`board_token_${boardId}`, token)
}

export function getBoardAuthHeaders(boardId: string): Record<string, string> {
  const headers: Record<string, string> = {}
  const accessToken = getAccessToken(boardId)
  if (accessToken) {
    headers['X-Access-Token'] = accessToken
  }
  const ownerToken = getOwnerToken(boardId)
  if (ownerToken) {
    headers['X-Owner-Token'] = ownerToken
  }
  return headers
}

export const getApiHost = (): string => {
  const envHost = import.meta.env.VITE_API_BASE_URL
  if (envHost && envHost !== '') return envHost
  const protocol = window.location.protocol === 'https:' ? 'https:' : 'http:'
  return `${protocol}//${window.location.hostname}:8000`
}

export async function joinPublicBoard(
  boardId: string,
  guestId: string,
): Promise<{ accessToken: string; role: 'editor' | 'viewer'; guestId: string }> {
  const guestToken = getGuestToken()
  const payload: { board_id: string; guest_id: string; guest_token?: string } = {
    board_id: boardId,
    guest_id: guestId,
  }
  if (guestToken) {
    payload.guest_token = guestToken
  }

  const res = await fetch(`${getApiHost()}/api/boards/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    throw new Error(`Public board session creation failed: ${res.status}`)
  }
  const data = await res.json()
  setGuestIdentity(data.guest_id, data.guest_token)
  return {
    accessToken: data.access_token,
    role: data.role,
    guestId: typeof data.guest_id === 'string' && data.guest_id ? data.guest_id : guestId,
  }
}
