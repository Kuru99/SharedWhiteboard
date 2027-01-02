export type BoardVisibility = 'public' | 'private'

const GUEST_ID_KEY = 'sharedwhiteboard_guest_id'
const GUEST_TOKEN_KEY = 'sharedwhiteboard_guest_token'
const GUEST_IDENTITY_LOCK_NAME = 'sharedwhiteboard_guest_identity_lock'
const GUEST_IDENTITY_LOCK_TTL_MS = 10000
const GUEST_IDENTITY_LOCK_HEARTBEAT_MS = 3000
const GUEST_IDENTITY_LOCK_WAIT_MS = 15000
const GUEST_IDENTITY_LOCK_RETRY_MS = 30
const OWNER_TOKEN_PREFIX = 'sharedwhiteboard_owner_token_'

let inTabGuestLockQueue: Promise<void> = Promise.resolve()

type GuestLockLease = {
  token: string
  expiresAt: number
}

function readGuestLockLease(): GuestLockLease | null {
  try {
    const raw = localStorage.getItem(GUEST_IDENTITY_LOCK_NAME)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<GuestLockLease>
    if (typeof parsed.token !== 'string' || typeof parsed.expiresAt !== 'number') {
      return null
    }
    return { token: parsed.token, expiresAt: parsed.expiresAt }
  } catch {
    return null
  }
}

function writeGuestLockLease(token: string, now: number): void {
  localStorage.setItem(
    GUEST_IDENTITY_LOCK_NAME,
    JSON.stringify({ token, expiresAt: now + GUEST_IDENTITY_LOCK_TTL_MS }),
  )
}

async function withFallbackGuestIdentityLock<T>(fn: () => Promise<T>): Promise<T> {
  const previous = inTabGuestLockQueue
  let releaseQueue: () => void = () => {}
  inTabGuestLockQueue = new Promise<void>((resolve) => {
    releaseQueue = resolve
  })

  await previous

  const token = `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`
  let acquired = false
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  const deadline = Date.now() + GUEST_IDENTITY_LOCK_WAIT_MS

  try {
    // Web Locks API 非対応環境向けのベストエフォート排他制御
    // （localStorage の read/write は完全な原子的操作ではないため厳密な排他は保証されない）
    while (!acquired && Date.now() < deadline) {
      const now = Date.now()
      const current = readGuestLockLease()
      if (!current || current.expiresAt <= now) {
        writeGuestLockLease(token, now)
        // 同時書き込みの競合を検出しやすくするため一度待機してから所有権を再確認する
        await new Promise((resolve) => setTimeout(resolve, 25))
        const confirmed = readGuestLockLease()
        acquired = confirmed?.token === token
      }
      if (!acquired) {
        await new Promise((resolve) => setTimeout(resolve, GUEST_IDENTITY_LOCK_RETRY_MS))
      }
    }

    if (!acquired) {
      throw new Error('Failed to acquire guest identity lock within timeout')
    }

    // API 通信が長引いた場合にロックが期限切れにならないよう定期的に TTL を延長する
    heartbeatTimer = setInterval(() => {
      try {
        const current = readGuestLockLease()
        if (current?.token === token) {
          writeGuestLockLease(token, Date.now())
        } else if (heartbeatTimer !== null) {
          clearInterval(heartbeatTimer)
          heartbeatTimer = null
        }
      } catch {
        // ignore storage errors during heartbeat
      }
    }, GUEST_IDENTITY_LOCK_HEARTBEAT_MS)

    return await fn()
  } finally {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
    if (acquired) {
      try {
        const current = readGuestLockLease()
        if (current?.token === token) {
          localStorage.removeItem(GUEST_IDENTITY_LOCK_NAME)
        }
      } catch {
        // ignore storage errors on cleanup
      }
    }
    releaseQueue()
  }
}

export async function withGuestIdentityLock<T>(fn: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
    return navigator.locks.request(GUEST_IDENTITY_LOCK_NAME, fn)
  }
  return withFallbackGuestIdentityLock(fn)
}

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

export function getStoredGuestIdentity(): { guestId: string; guestToken: string } {
  return {
    guestId: localStorage.getItem(GUEST_ID_KEY) || '',
    guestToken: localStorage.getItem(GUEST_TOKEN_KEY) || '',
  }
}

export function setGuestIdentity(guestId?: string, guestToken?: string): void {
  const prevGuestId = localStorage.getItem(GUEST_ID_KEY) || ''
  const hasNewGuestId = typeof guestId === 'string' && guestId.trim() !== ''
  const hasNewGuestToken = typeof guestToken === 'string' && guestToken !== ''

  if (hasNewGuestId) {
    localStorage.setItem(GUEST_ID_KEY, guestId)
    if (guestId !== prevGuestId && !hasNewGuestToken) {
      localStorage.removeItem(GUEST_TOKEN_KEY)
    }
  }
  if (hasNewGuestToken) {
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
  return withGuestIdentityLock(async () => {
    const stored = getStoredGuestIdentity()
    const effectiveGuestId = stored.guestId || guestId
    const payload: { board_id: string; guest_id: string; guest_token?: string } = {
      board_id: boardId,
      guest_id: effectiveGuestId,
    }
    if (stored.guestToken) {
      payload.guest_token = stored.guestToken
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
      guestId: typeof data.guest_id === 'string' && data.guest_id ? data.guest_id : effectiveGuestId,
    }
  })
}
