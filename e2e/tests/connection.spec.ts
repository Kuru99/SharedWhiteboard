import {
  expect,
  test,
  type BrowserContext,
  type WebSocketRoute,
} from '@playwright/test';
import {
  canvasPixelSnapshot,
  compareCanvasPixels,
  createPublicBoard,
  drawLine,
  openPublicBoard,
} from './helpers';

interface HeldSyncComplete {
  route: WebSocketRoute;
  message: string | Buffer;
}

function installWebSocketProxy(context: BrowserContext) {
  let activeRoute: WebSocketRoute | null = null;
  let holdNextSyncComplete = false;
  let heldSyncComplete: HeldSyncComplete | null = null;

  context.routeWebSocket((url) => url.pathname === '/ws', (route) => {
    activeRoute = route;
    const server = route.connectToServer();
    server.onMessage((message) => {
      const payload = typeof message === 'string' ? message : message.toString('utf8');
      const data = JSON.parse(payload) as { type?: string };
      if (data.type === 'sync_complete' && holdNextSyncComplete) {
        holdNextSyncComplete = false;
        heldSyncComplete = { route, message };
        return;
      }
      route.send(message);
    });
  });

  return {
    closeCurrentConnection() {
      if (!activeRoute) throw new Error('No proxied WebSocket connection is active');
      const route = activeRoute;
      activeRoute = null;
      route.close({ code: 1001, reason: 'E2E network interruption' });
    },
    holdNextSyncComplete() {
      holdNextSyncComplete = true;
    },
    async waitForHeldSyncComplete(): Promise<HeldSyncComplete> {
      await expect.poll(() => heldSyncComplete !== null, {
        timeout: 15_000,
        message: 'The reconnecting WebSocket did not send sync_complete',
      }).toBe(true);
      if (!heldSyncComplete) throw new Error('The sync_complete message was not held');
      return heldSyncComplete;
    },
    releaseSyncComplete() {
      if (!heldSyncComplete) throw new Error('There is no held sync_complete message');
      heldSyncComplete.route.send(heldSyncComplete.message);
      heldSyncComplete = null;
    },
  };
}

async function drawLineAt(page: import('@playwright/test').Page, yStart: number, yEnd: number): Promise<void> {
  const canvas = page.locator('canvas');
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error('Whiteboard canvas is not visible');
  await page.locator('button[title="ペン"]').click();
  await page.mouse.move(bounds.x + bounds.width * 0.2, bounds.y + bounds.height * yStart);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.8, bounds.y + bounds.height * yEnd, { steps: 8 });
  await page.mouse.up();
}

async function eraseExistingLine(page: import('@playwright/test').Page): Promise<void> {
  const canvas = page.locator('canvas');
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error('Whiteboard canvas is not visible');
  await page.locator('button[title="消しゴム"]').click();
  await page.mouse.move(bounds.x + bounds.width * 0.25, bounds.y + bounds.height * 0.45);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.75, bounds.y + bounds.height * 0.55, { steps: 8 });
  await page.mouse.up();
}

async function ensureMoreMenuOpen(page: import('@playwright/test').Page): Promise<void> {
  const trigger = page.locator('.more-menu-toggle');
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') {
    await trigger.click();
  }
  await expect(page.locator('#toolbar-more-menu')).toBeVisible();
}

test('blocks edits while disconnected and syncing, then resumes after server sync', async ({ browser, page }) => {
  const proxy = installWebSocketProxy(page.context());
  const boardId = await createPublicBoard(page, `E2E connection ${Date.now()}`);
  await openPublicBoard(page, boardId);
  await drawLine(page);
  const authoritativePixels = await canvasPixelSnapshot(page);

  const canvas = page.locator('canvas');
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error('Whiteboard canvas is not visible');
  await page.locator('button[title="テキスト入力"]').click();
  await canvas.click({
    position: { x: bounds.width * 0.85, y: bounds.height * 0.8 },
  });
  const textInput = page.locator('.text-input-overlay input');
  await expect(textInput).toBeVisible();
  await textInput.fill('must not be saved');

  proxy.holdNextSyncComplete();
  proxy.closeCurrentConnection();
  await expect(page.getByRole('status')).toHaveText('切断');
  await expect(textInput).toHaveCount(0);

  await drawLine(page);
  await eraseExistingLine(page);
  await page.keyboard.press('Control+z');
  let clearDialogCount = 0;
  page.on('dialog', async (dialog) => {
    clearDialogCount += 1;
    await dialog.dismiss();
  });
  await ensureMoreMenuOpen(page);
  await page.locator('button[title="全消去"]').evaluate((button) => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await page.locator('button[title="テキスト入力"]').click();
  await canvas.click({
    position: { x: bounds.width * 0.85, y: bounds.height * 0.7 },
  });
  await expect(textInput).toHaveCount(0);
  expect(clearDialogCount).toBe(0);
  await expect.poll(async () => compareCanvasPixels(
    authoritativePixels,
    await canvasPixelSnapshot(page),
  )).toMatchObject({
    dimensionsMatch: true,
    pixelDataLengthMatch: true,
    differentPixelCount: 0,
  });

  const verificationContext = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 1,
  });
  try {
    const verificationPage = await verificationContext.newPage();
    await openPublicBoard(verificationPage, boardId);
    await expect.poll(async () => compareCanvasPixels(
      authoritativePixels,
      await canvasPixelSnapshot(verificationPage),
    )).toMatchObject({
      dimensionsMatch: true,
      pixelDataLengthMatch: true,
      differentPixelCount: 0,
    });

    await proxy.waitForHeldSyncComplete();
    await expect(page.getByRole('status')).toHaveText('同期中');
    await expect.poll(async () => compareCanvasPixels(
      authoritativePixels,
      await canvasPixelSnapshot(page),
    )).toMatchObject({
      dimensionsMatch: true,
      pixelDataLengthMatch: true,
      differentPixelCount: 0,
    });

    await drawLine(page);
    await eraseExistingLine(page);
    await page.keyboard.press('Control+z');
    await ensureMoreMenuOpen(page);
    await page.locator('button[title="全消去"]').evaluate((button) => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await page.locator('button[title="テキスト入力"]').click();
    await canvas.click({
      position: { x: bounds.width * 0.85, y: bounds.height * 0.6 },
    });
    await expect(textInput).toHaveCount(0);
    expect(clearDialogCount).toBe(0);
    await expect.poll(async () => compareCanvasPixels(
      authoritativePixels,
      await canvasPixelSnapshot(page),
    )).toMatchObject({
      dimensionsMatch: true,
      pixelDataLengthMatch: true,
      differentPixelCount: 0,
    });

    proxy.releaseSyncComplete();
    await expect(page.getByRole('status')).toHaveText('接続済み');
    await drawLineAt(page, 0.7, 0.75);
    await expect.poll(async () => compareCanvasPixels(
      await canvasPixelSnapshot(page),
      await canvasPixelSnapshot(verificationPage),
    ), {
      timeout: 15_000,
      intervals: [100, 250, 500, 1_000],
    }).toMatchObject({
      dimensionsMatch: true,
      pixelDataLengthMatch: true,
      differentPixelCount: 0,
    });
    expect(compareCanvasPixels(
      authoritativePixels,
      await canvasPixelSnapshot(page),
    ).differentPixelCount).toBeGreaterThan(0);
  } finally {
    await verificationContext.close();
  }
});

test('shows connection status states with live region attributes', async ({ page }) => {
  await page.context().routeWebSocket((url) => url.pathname === '/ws', (route) => {
    const server = route.connectToServer();
    server.onMessage((message) => {
      route.send(message);
    });
  });

  await createPublicBoard(page, `E2E status states ${Date.now()}`);

  const header = page.getByRole('banner');
  await expect(header.locator('.status-indicator')).toHaveCount(0);
  await expect(header.getByText('Live', { exact: true })).toHaveCount(0);

  const status = page.getByRole('status');
  await expect(status).toBeVisible();
  await expect(status).toHaveAttribute('aria-live', 'polite');
  await expect(status).toHaveAttribute('data-connection-state', 'connected');
  await expect(status).toHaveText('接続済み');
});

test('displays connecting, disconnected, reconnecting, syncing, and connected labels', async ({ page }) => {
  interface WsMockApi {
    totalCount(): number;
    activeCount(): number;
    openLatest(): void;
    closeLatest(code?: number, reason?: string): void;
    messageLatest(data: unknown): void;
  }

  await page.addInitScript(() => {
    const NativeWebSocket = window.WebSocket;
    const sockets: Array<{
      url: string;
      readyState: number;
      onopen: ((event: Event) => void) | null;
      onmessage: ((event: MessageEvent) => void) | null;
      onclose: ((event: CloseEvent) => void) | null;
      onerror: ((event: Event) => void) | null;
      dispatch: (type: string, event: Event) => void;
    }> = [];

    class MockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      readonly CONNECTING = 0;
      readonly OPEN = 1;
      readonly CLOSING = 2;
      readonly CLOSED = 3;

      url: string;
      readyState = MockWebSocket.CONNECTING;
      bufferedAmount = 0;
      extensions = '';
      protocol = '';
      binaryType: BinaryType = 'blob';
      onopen: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onclose: ((event: CloseEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;

      private listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

      constructor(url: string | URL) {
        this.url = String(url);
        sockets.push(this);
      }

      addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        let set = this.listeners.get(type);
        if (!set) {
          set = new Set();
          this.listeners.set(type, set);
        }
        set.add(listener);
      }

      removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        this.listeners.get(type)?.delete(listener);
      }

      dispatch(type: string, event: Event) {
        if (type === 'open') this.onopen?.(event);
        if (type === 'message') this.onmessage?.(event as MessageEvent);
        if (type === 'close') this.onclose?.(event as CloseEvent);
        if (type === 'error') this.onerror?.(event);
        const set = this.listeners.get(type);
        if (!set) return;
        for (const listener of set) {
          if (typeof listener === 'function') {
            listener.call(this as unknown as WebSocket, event);
          } else {
            listener.handleEvent(event);
          }
        }
      }

      send(_data: string | ArrayBufferLike | Blob | ArrayBufferView) {
        // Test mock accepts outgoing messages without forwarding to a server.
      }

      close(code = 1000, reason = '') {
        if (this.readyState === MockWebSocket.CLOSED) return;
        this.readyState = MockWebSocket.CLOSED;
        this.dispatch('close', new CloseEvent('close', { code, reason, wasClean: code === 1000 }));
      }
    }

    const getLatestActive = () => {
      for (let i = sockets.length - 1; i >= 0; i -= 1) {
        if (sockets[i].readyState !== MockWebSocket.CLOSED) {
          return sockets[i];
        }
      }
      return null;
    };

    const PatchedWebSocket = function (url: string | URL, protocols?: string | string[]) {
      const target = String(url);
      if (target.includes('/ws')) {
        return new MockWebSocket(target);
      }
      return protocols !== undefined
        ? new NativeWebSocket(url, protocols)
        : new NativeWebSocket(url);
    } as unknown as typeof WebSocket;

    Object.assign(PatchedWebSocket, {
      CONNECTING: NativeWebSocket.CONNECTING,
      OPEN: NativeWebSocket.OPEN,
      CLOSING: NativeWebSocket.CLOSING,
      CLOSED: NativeWebSocket.CLOSED,
    });
    PatchedWebSocket.prototype = NativeWebSocket.prototype;
    window.WebSocket = PatchedWebSocket;

    (window as unknown as { __wsMock: WsMockApi }).__wsMock = {
      totalCount: () => sockets.length,
      activeCount: () => sockets.filter((s) => s.readyState !== MockWebSocket.CLOSED).length,
      openLatest: () => {
        const socket = getLatestActive();
        if (!socket) throw new Error('No active mock WebSocket to open');
        if (socket.readyState !== MockWebSocket.CONNECTING) return;
        socket.readyState = MockWebSocket.OPEN;
        socket.dispatch('open', new Event('open'));
      },
      closeLatest: (code = 1001, reason = 'E2E disconnect') => {
        const socket = getLatestActive();
        if (!socket) throw new Error('No active mock WebSocket to close');
        socket.readyState = MockWebSocket.CLOSED;
        socket.dispatch('close', new CloseEvent('close', { code, reason, wasClean: false }));
      },
      messageLatest: (data: unknown) => {
        const socket = getLatestActive();
        if (!socket) throw new Error('No active mock WebSocket to receive message');
        socket.dispatch('message', new MessageEvent('message', { data: JSON.stringify(data) }));
      },
    };
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'ホワイトボード一覧の表示切替' }).click();
  await page.getByRole('button', { name: /新規作成/ }).click();
  await page.getByPlaceholder('ボード名を入力...').fill(`E2E all statuses ${Date.now()}`);
  const creation = page.waitForResponse((response) =>
    response.url().endsWith('/api/boards/create') &&
    response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '作成', exact: true }).click();
  const response = await creation;
  expect(response.ok()).toBeTruthy();
  const result: { board: { id: string } } = await response.json();

  const status = page.getByRole('status');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __wsMock: WsMockApi }).__wsMock.activeCount()))
    .toBeGreaterThan(0);
  await expect(status).toHaveAttribute('aria-live', 'polite');
  await expect(status).toHaveAttribute('data-connection-state', 'connecting');
  await expect(status).toHaveText('接続中');

  await page.evaluate(() => (window as unknown as { __wsMock: WsMockApi }).__wsMock.openLatest());
  await expect(status).toHaveAttribute('data-connection-state', 'syncing');
  await expect(status).toHaveText('同期中');

  const countBeforeClose = await page.evaluate(
    () => (window as unknown as { __wsMock: WsMockApi }).__wsMock.totalCount(),
  );
  await page.evaluate(() => (window as unknown as { __wsMock: WsMockApi }).__wsMock.closeLatest(1001, 'E2E disconnect'));
  await expect(status).toHaveAttribute('data-connection-state', 'disconnected');
  await expect(status).toHaveText('切断');

  await expect.poll(
    () => page.evaluate(() => (window as unknown as { __wsMock: WsMockApi }).__wsMock.totalCount()),
    { timeout: 5_000 },
  ).toBeGreaterThan(countBeforeClose);
  await expect(status).toHaveAttribute('data-connection-state', 'reconnecting');
  await expect(status).toHaveText('再接続中');

  await page.evaluate(() => (window as unknown as { __wsMock: WsMockApi }).__wsMock.openLatest());
  await expect(status).toHaveAttribute('data-connection-state', 'syncing');
  await expect(status).toHaveText('同期中');

  await page.evaluate(
    (boardId) => (window as unknown as { __wsMock: WsMockApi }).__wsMock.messageLatest({
      type: 'sync_complete',
      boardId,
    }),
    result.board.id,
  );
  await expect(status).toHaveAttribute('data-connection-state', 'connected');
  await expect(status).toHaveText('接続済み');
});
