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
  let phase: 'hold-initial' | 'allow-reconnect' = 'hold-initial';
  const initialRoutes = new Set<WebSocketRoute>();
  let reconnectedRoute: WebSocketRoute | null = null;
  let heldSyncComplete: string | Buffer | null = null;

  await page.context().routeWebSocket((url) => url.pathname === '/ws', (route) => {
    if (phase === 'hold-initial') {
      initialRoutes.add(route);
      route.onClose(() => {
        initialRoutes.delete(route);
      });
      return;
    }

    const server = route.connectToServer();
    server.onMessage((message) => {
      const payload = typeof message === 'string' ? message : message.toString('utf8');
      const data = JSON.parse(payload) as { type?: string };
      if (data.type === 'sync_complete' && heldSyncComplete === null) {
        reconnectedRoute = route;
        heldSyncComplete = message;
        return;
      }
      route.send(message);
    });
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

  const status = page.getByRole('status');
  await expect.poll(() => initialRoutes.size).toBeGreaterThan(0);
  await expect(status).toHaveAttribute('aria-live', 'polite');
  await expect(status).toHaveAttribute('data-connection-state', 'connecting');
  await expect(status).toHaveText('接続中');

  phase = 'allow-reconnect';
  const routesToClose = Array.from(initialRoutes);
  initialRoutes.clear();
  for (const route of routesToClose) {
    route.close({ code: 1001, reason: 'E2E disconnect' });
  }

  await expect(status).toHaveAttribute('data-connection-state', 'disconnected');
  await expect(status).toHaveText('切断');

  await expect(status).toHaveAttribute('data-connection-state', 'reconnecting', { timeout: 5_000 });
  await expect(status).toHaveText('再接続中');

  await expect(status).toHaveAttribute('data-connection-state', 'syncing', { timeout: 5_000 });
  await expect(status).toHaveText('同期中');

  if (!reconnectedRoute || heldSyncComplete === null) {
    throw new Error('Expected reconnected WebSocket sync_complete message to be held');
  }
  (reconnectedRoute as WebSocketRoute).send(heldSyncComplete);
  await expect(status).toHaveAttribute('data-connection-state', 'connected');
  await expect(status).toHaveText('接続済み');
});
