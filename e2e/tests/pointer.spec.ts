import { expect, test, type Page } from '@playwright/test';
import {
  canvasPixelBounds,
  createPublicBoard,
  drawnPixelCount,
  drawLine,
} from './helpers';

interface TouchPoint {
  id: number;
  x: number;
  y: number;
}

type TouchEventType = 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel';

interface TouchController {
  dispatch: (type: TouchEventType, points: TouchPoint[]) => Promise<void>;
  close: () => Promise<void>;
}

async function createTouchController(page: Page): Promise<TouchController> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

  return {
    dispatch: async (type, points) => {
      await cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map((point) => ({
          id: point.id,
          x: point.x,
          y: point.y,
          radiusX: 1,
          radiusY: 1,
          force: 1,
        })),
      });
    },
    close: async () => {
      try {
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      } finally {
        await cdp.detach();
      }
    },
  };
}

async function canvasPoint(page: Page, x: number, y: number) {
  const bounds = await page.locator('canvas').boundingBox();
  if (!bounds) throw new Error('Whiteboard canvas is not visible');
  return { x: bounds.x + bounds.width * x, y: bounds.y + bounds.height * y };
}

async function touchLine(page: Page, touch: TouchController, id = 0) {
  const start = await canvasPoint(page, 0.25, 0.45);
  const end = await canvasPoint(page, 0.75, 0.55);
  await touch.dispatch('touchStart', [{ id, ...start }]);
  for (let step = 1; step <= 8; step += 1) {
    await touch.dispatch('touchMove', [{
      id,
      x: start.x + (end.x - start.x) * step / 8,
      y: start.y + (end.y - start.y) * step / 8,
    }]);
  }
  await touch.dispatch('touchEnd', []);
}

async function panWithMouse(page: Page, button: 'middle' | 'right' | 'left', useAlt = false) {
  const start = await canvasPoint(page, 0.4, 0.5);
  const end = { x: start.x + 80, y: start.y + 35 };
  if (useAlt) await page.keyboard.down('Alt');
  await page.mouse.move(start.x, start.y);
  await page.mouse.down({ button });
  await page.mouse.move(end.x, end.y, { steps: 4 });
  await page.mouse.up({ button });
  if (useAlt) await page.keyboard.up('Alt');
}

test.describe('Canvas Pointer Events', () => {
  test('mouse drawing keeps capture outside the canvas, commits on pointerup, and supports undo', async ({ page }) => {
    await createPublicBoard(page, `E2E pointer mouse ${Date.now()}`);
    const canvas = page.locator('canvas');
    const bounds = await canvas.boundingBox();
    if (!bounds) throw new Error('Whiteboard canvas is not visible');

    await page.locator('button[title="ペン"]').click();
    await page.mouse.move(bounds.x + bounds.width * 0.2, bounds.y + bounds.height * 0.4);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width + 40, bounds.y + bounds.height * 0.45, { steps: 3 });
    await page.mouse.move(bounds.x + bounds.width * 0.8, bounds.y + bounds.height * 0.6, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => drawnPixelCount(page)).toBeGreaterThan(0);

    await page.locator('button[title="元に戻す"]').click();
    await expect.poll(() => drawnPixelCount(page)).toBe(0);
  });

  test('middle, right, and Alt+left mouse drags pan the canvas', async ({ page }) => {
    await createPublicBoard(page, `E2E pointer mouse pan ${Date.now()}`);
    await drawLine(page);
    await expect.poll(() => canvasPixelBounds(page)).not.toBeNull();

    for (const operation of [
      { button: 'middle' as const, useAlt: false },
      { button: 'right' as const, useAlt: false },
      { button: 'left' as const, useAlt: true },
    ]) {
      const before = await canvasPixelBounds(page);
      await panWithMouse(page, operation.button, operation.useAlt);
      expect(before).not.toBeNull();
      await expect.poll(async () => (await canvasPixelBounds(page))?.minX).not.toBe(before?.minX);
      const moreMenuTrigger = page.locator('.more-menu-toggle');
      if ((await moreMenuTrigger.getAttribute('aria-expanded')) !== 'true') {
        await moreMenuTrigger.click();
      }
      await expect(page.locator('#toolbar-more-menu')).toBeVisible();
      await page.getByRole('button', { name: 'キャンバス位置をリセット' }).click();
      await expect.poll(async () => (await canvasPixelBounds(page))?.minX).toBe(before?.minX);
    }
  });

  test('supports one-finger drawing and commits the stroke when a second finger starts panning', async ({ page }) => {
    await createPublicBoard(page, `E2E pointer touch switch ${Date.now()}`);
    const touch = await createTouchController(page);
    try {
      const first = await canvasPoint(page, 0.3, 0.45);
      const second = await canvasPoint(page, 0.7, 0.5);
      const secondFinger = await canvasPoint(page, 0.5, 0.7);

      await touch.dispatch('touchStart', [{ id: 0, ...first }]);
      await touch.dispatch('touchMove', [{ id: 0, ...second }]);
      await touch.dispatch('touchStart', [{ id: 0, ...second }, { id: 1, ...secondFinger }]);
      await touch.dispatch('touchMove', [
        { id: 0, x: second.x + 30, y: second.y + 20 },
        { id: 1, x: secondFinger.x + 30, y: secondFinger.y + 20 },
      ]);
      await touch.dispatch('touchEnd', []);
      await expect.poll(() => drawnPixelCount(page)).toBeGreaterThan(0);
    } finally {
      await touch.close();
    }
  });

  test('uses the two-finger midpoint for touch panning and blocks the remaining finger until all fingers leave', async ({ page }) => {
    await createPublicBoard(page, `E2E pointer touch pan ${Date.now()}`);
    const touch = await createTouchController(page);
    try {
      await touchLine(page, touch, 0);
      await expect.poll(() => drawnPixelCount(page)).toBeGreaterThan(0);
      const p1 = await canvasPoint(page, 0.35, 0.45);
      const p2 = await canvasPoint(page, 0.55, 0.45);
      const before = await canvasPixelBounds(page);
      const pixelsBefore = await drawnPixelCount(page);

      await touch.dispatch('touchStart', [{ id: 0, ...p1 }, { id: 1, ...p2 }]);
      await touch.dispatch('touchMove', [
        { id: 0, x: p1.x + 70, y: p1.y + 25 },
        { id: 1, x: p2.x + 70, y: p2.y + 25 },
      ]);
      await touch.dispatch('touchEnd', [{ id: 1, x: p2.x + 70, y: p2.y + 25 }]);
      await expect.poll(async () => (await canvasPixelBounds(page))?.minX).not.toBe(before?.minX);

      // The remaining finger is blocked and must not start a stroke.
      await touch.dispatch('touchMove', [{ id: 1, x: p2.x + 140, y: p2.y + 25 }]);
      await touch.dispatch('touchEnd', []);
      await expect.poll(() => drawnPixelCount(page)).toBe(pixelsBefore);

      await touchLine(page, touch, 0);
      await expect.poll(() => drawnPixelCount(page)).toBeGreaterThan(pixelsBefore);
    } finally {
      await touch.close();
    }
  });

  test('finalizes a stroke on pointercancel and accepts a later operation', async ({ page }) => {
    await createPublicBoard(page, `E2E pointer cancel ${Date.now()}`);
    const touch = await createTouchController(page);
    try {
      const start = await canvasPoint(page, 0.25, 0.45);
      const end = await canvasPoint(page, 0.65, 0.5);
      await touch.dispatch('touchStart', [{ id: 0, ...start }]);
      await touch.dispatch('touchMove', [{ id: 0, ...end }]);
      await touch.dispatch('touchCancel', []);
      await expect.poll(() => drawnPixelCount(page)).toBeGreaterThan(0);

      // A two-finger cancellation must also leave the state ready for a new stroke.
      const p1 = await canvasPoint(page, 0.35, 0.45);
      const p2 = await canvasPoint(page, 0.55, 0.45);
      await touch.dispatch('touchStart', [{ id: 0, ...p1 }, { id: 1, ...p2 }]);
      await touch.dispatch('touchMove', [
        { id: 0, x: p1.x + 25, y: p1.y + 25 },
        { id: 1, x: p2.x + 25, y: p2.y + 25 },
      ]);
      await touch.dispatch('touchCancel', []);
      await touchLine(page, touch, 0);
      await expect.poll(() => drawnPixelCount(page)).toBeGreaterThan(0);
    } finally {
      await touch.close();
    }
  });

  test('keeps three-finger input blocked without corrupting the next stroke', async ({ page }) => {
    await createPublicBoard(page, `E2E pointer three fingers ${Date.now()}`);
    const touch = await createTouchController(page);
    try {
      const p1 = await canvasPoint(page, 0.35, 0.45);
      const p2 = await canvasPoint(page, 0.5, 0.45);
      const p3 = await canvasPoint(page, 0.65, 0.45);

      // Verify the required 1 -> 2 -> 3 transition, not only a simultaneous start.
      await touch.dispatch('touchStart', [{ id: 0, ...p1 }]);
      await touch.dispatch('touchMove', [{ id: 0, x: p1.x + 35, y: p1.y + 10 }]);
      await touch.dispatch('touchStart', [
        { id: 0, x: p1.x + 35, y: p1.y + 10 },
        { id: 1, ...p2 },
      ]);
      await touch.dispatch('touchStart', [
        { id: 0, x: p1.x + 35, y: p1.y + 10 },
        { id: 1, ...p2 },
        { id: 2, ...p3 },
      ]);
      await expect.poll(() => drawnPixelCount(page)).toBeGreaterThan(0);
      const pixelsAfterSecondFinger = await drawnPixelCount(page);
      await touch.dispatch('touchMove', [
        { id: 0, x: p1.x + 65, y: p1.y + 40 },
        { id: 1, x: p2.x + 30, y: p2.y + 30 },
        { id: 2, x: p3.x + 30, y: p3.y + 30 },
      ]);
      await expect.poll(() => drawnPixelCount(page)).toBe(pixelsAfterSecondFinger);
      await touch.dispatch('touchEnd', []);

      await touchLine(page, touch, 0);
      await expect.poll(() => drawnPixelCount(page)).toBeGreaterThan(pixelsAfterSecondFinger);
    } finally {
      await touch.close();
    }
  });

  test('keeps text placement click-based and does not create a second input after touch pan', async ({ page }) => {
    await createPublicBoard(page, `E2E pointer text ${Date.now()}`);
    const touch = await createTouchController(page);
    try {
      await page.locator('button[title="テキスト入力"]').click();
      const point = await canvasPoint(page, 0.4, 0.4);
      await page.mouse.click(point.x, point.y);
      await page.locator('.text-input-overlay input').fill('pointer text');
      await page.locator('.text-input-overlay input').press('Enter');
      await expect.poll(() => drawnPixelCount(page)).toBeGreaterThan(0);

      await touch.dispatch('touchStart', [{ id: 0, ...point }, { id: 1, x: point.x + 40, y: point.y }]);
      await touch.dispatch('touchMove', [
        { id: 0, x: point.x + 30, y: point.y + 20 },
        { id: 1, x: point.x + 70, y: point.y + 20 },
      ]);
      await touch.dispatch('touchEnd', []);
      await expect(page.locator('.text-input-overlay input')).toHaveCount(0);
    } finally {
      await touch.close();
    }
  });

  test('viewer cannot draw but can pan with a mouse pointer', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'ホワイトボード一覧の表示切替' }).click();
    await page.getByRole('button', { name: /新規作成/ }).click();
    await page.getByPlaceholder('ボード名を入力...').fill(`E2E pointer viewer ${Date.now()}`);
    await page.getByRole('button', { name: /プライベート/ }).click();
    const creation = page.waitForResponse((response) => (
      response.url().endsWith('/api/boards/create') && response.request().method() === 'POST'
    ));
    await page.getByRole('button', { name: '作成', exact: true }).click();
    const response = await creation;
    expect(response.ok()).toBeTruthy();
    const result: { board: { id: string; view_password: string } } = await response.json();
    await page.getByRole('button', { name: 'ボードを開く →' }).click();
    await expect(page.locator('canvas')).toBeVisible();
    await drawLine(page);

    const browser = page.context().browser();
    expect(browser).not.toBeNull();
    if (!browser) return;
    const viewerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const viewerPage = await viewerContext.newPage();
    try {
      await viewerPage.goto(`/?boardId=${encodeURIComponent(result.board.id)}`);
      await viewerPage.locator('#board-password').fill(result.board.view_password);
      await viewerPage.getByRole('button', { name: '入室する' }).click();
      await expect(viewerPage.locator('canvas')).toBeVisible();
      await expect(viewerPage.getByRole('banner').locator('.role-badge.viewer')).toHaveText('閲覧者');
      await expect(viewerPage.getByRole('banner').locator('.role-badge.viewer')).toHaveAttribute('title', '閲覧者：閲覧のみ可能');
      await expect(viewerPage.getByText('閲覧専用モード（描画はできません）')).toHaveCount(0);

      const before = await canvasPixelBounds(viewerPage);
      const point = await canvasPoint(viewerPage, 0.4, 0.5);
      await viewerPage.mouse.move(point.x, point.y);
      await viewerPage.mouse.down({ button: 'right' });
      await viewerPage.mouse.move(point.x + 60, point.y + 20, { steps: 3 });
      await viewerPage.mouse.up({ button: 'right' });
      await expect.poll(async () => (await canvasPixelBounds(viewerPage))?.minX).not.toBe(before?.minX);

      const pixelsBeforeLeftDrag = await drawnPixelCount(viewerPage);
      await viewerPage.mouse.move(point.x, point.y);
      await viewerPage.mouse.down();
      await viewerPage.mouse.move(point.x + 80, point.y + 30, { steps: 3 });
      await viewerPage.mouse.up();
      await expect.poll(() => drawnPixelCount(viewerPage)).toBe(pixelsBeforeLeftDrag);
    } finally {
      await viewerContext.close();
    }
  });
});
