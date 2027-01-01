import { expect, test } from '@playwright/test';
import {
  canvasPixelSnapshot,
  compareCanvasPixels,
  createPublicBoard,
  drawLine,
  expectCanvasToContainDrawing,
  openPublicBoard,
} from './helpers';

test('restores saved drawing after reloading the board', async ({ page }) => {
  await createPublicBoard(page, `E2E restore ${Date.now()}`);

  await drawLine(page);
  await expectCanvasToContainDrawing(page);

  await page.reload();
  await page.locator('canvas').waitFor({ state: 'visible' });
  await expectCanvasToContainDrawing(page);
});

test('restores Redis history in a new browser context without the creator localStorage', async ({ browser, page }) => {
  const boardId = await createPublicBoard(page, `E2E Redis restore ${Date.now()}`);
  await openPublicBoard(page, boardId);
  await drawLine(page);
  await expectCanvasToContainDrawing(page);
  const authoritativePixels = await canvasPixelSnapshot(page);

  const freshContext = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 1,
  });
  try {
    const initialStorage = await freshContext.storageState();
    expect(initialStorage.origins).toEqual([]);

    const freshPage = await freshContext.newPage();
    await openPublicBoard(freshPage, boardId);
    await expectCanvasToContainDrawing(freshPage);
    await expect.poll(async () => compareCanvasPixels(
      authoritativePixels,
      await canvasPixelSnapshot(freshPage),
    )).toMatchObject({
      dimensionsMatch: true,
      pixelDataLengthMatch: true,
      differentPixelCount: 0,
    });
  } finally {
    await freshContext.close();
  }
});

test('prefers Redis over stale localStorage and does not replace server history', async ({ browser, page }) => {
  const boardId = await createPublicBoard(page, `E2E Redis priority ${Date.now()}`);
  await openPublicBoard(page, boardId);
  await drawLine(page);
  await expectCanvasToContainDrawing(page);
  const authoritativePixels = await canvasPixelSnapshot(page);
  const staleElementId = 'stale-local-storage-line';
  await page.evaluate(({ key, boardId: cacheBoardId, elementId }) => {
    localStorage.setItem(key, JSON.stringify({
      boardId: cacheBoardId,
      timestamp: new Date(0).toISOString(),
      elements: [{
        id: elementId,
        type: 'line',
        undoOwner: 'stale-local-user',
        undoId: 'stale-local-undo',
        points: [{ x: 100, y: 250 }, { x: 600, y: 250 }],
        color: '#eb4d4b',
        width: 18,
      }],
    }));
  }, { key: `board-${boardId}`, boardId, elementId: staleElementId });

  await page.reload();
  await expect(page.getByRole('status')).toHaveText('接続済み');
  await expect.poll(async () => compareCanvasPixels(
    authoritativePixels,
    await canvasPixelSnapshot(page),
  )).toMatchObject({
    dimensionsMatch: true,
    pixelDataLengthMatch: true,
    differentPixelCount: 0,
  });
  const refreshedCache = await page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) as { elements: Array<{ id: string }> } : null;
  }, `board-${boardId}`);
  expect(refreshedCache?.elements.some((element) => element.id === staleElementId)).toBe(false);

  const freshContext = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 1,
  });
  try {
    expect((await freshContext.storageState()).origins).toEqual([]);
    const freshPage = await freshContext.newPage();
    await openPublicBoard(freshPage, boardId);
    await expect.poll(async () => compareCanvasPixels(
      authoritativePixels,
      await canvasPixelSnapshot(freshPage),
    )).toMatchObject({
      dimensionsMatch: true,
      pixelDataLengthMatch: true,
      differentPixelCount: 0,
    });
  } finally {
    await freshContext.close();
  }
});
