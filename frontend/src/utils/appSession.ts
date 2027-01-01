export type BoardVisibility = 'public' | 'private'

// ゲストIDをlocalStorageで管理
export function getOrCreateGuestId(): string {
  const key = 'sharedwhiteboard_guest_id'
  let id = localStorage.getItem(key)
  if (!id) {
    id = `guest-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`
    localStorage.setItem(key, id)
  }
  return id
}

// アクセストークン管理（ボードIDごと）
export function getAccessToken(boardId: string): string {
  return sessionStorage.getItem(`board_token_${boardId}`) || ''
}

export function setAccessToken(boardId: string, token: string): void {
  sessionStorage.setItem(`board_token_${boardId}`, token)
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
): Promise<{ accessToken: string; role: 'editor' | 'viewer' }> {
  const res = await fetch(`${getApiHost()}/api/boards/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ board_id: boardId, guest_id: guestId }),
  })
  if (!res.ok) {
    throw new Error(`Public board session creation failed: ${res.status}`)
  }
  const data = await res.json()
  return { accessToken: data.access_token, role: data.role }
}
