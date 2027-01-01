import { expect, test } from '@playwright/test';
import {
  canvasDimensions,
  canvasPixelSnapshot,
  compareCanvasPixels,
  createPublicBoard,
  drawLine,
  drawnPixelCount,
  expectCanvasToContainDrawing,
} from './helpers';

test('synchronizes identical canvas pixels to an independent browser context over WebSocket', async ({ browser }) => {
  const viewport = { width: 1280, height: 900 };
  const firstContext = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  try {
    const secondContext = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    try {
      const firstPage = await firstContext.newPage();
      const secondPage = await secondContext.newPage();
      const boardId = await createPublicBoard(firstPage, `E2E sync ${Date.now()}`);
      const firstWebSocket = firstPage.waitForEvent('websocket', {
        predicate: (socket) => socket.url().includes(`/ws?boardId=${boardId}`),
      });
      await firstPage.goto(`/?boardId=${encodeURIComponent(boardId)}`);
      await expect(firstPage.locator('canvas')).toBeVisible();
      await firstWebSocket;
      await expect(firstPage.getByRole('status')).toHaveText('接続済み');

      const secondWebSocket = secondPage.waitForEvent('websocket', {
        predicate: (socket) => socket.url().includes(`/ws?boardId=${boardId}`),
      });
      await secondPage.goto(`/?boardId=${encodeURIComponent(boardId)}`);
      await expect(secondPage.locator('canvas')).toBeVisible();
      await secondWebSocket;
      await expect(secondPage.getByRole('status')).toHaveText('接続済み');

      await expect.poll(async () => {
        const [first, second] = await Promise.all([
          canvasDimensions(firstPage),
          canvasDimensions(secondPage),
        ]);
        return {
          dimensionsMatch: first.width > 0 && first.height > 0 &&
            first.width === second.width && first.height === second.height &&
            first.matchParent && second.matchParent,
          first,
          second,
        };
      }).toMatchObject({ dimensionsMatch: true });
      await expect.poll(() => drawnPixelCount(secondPage)).toBe(0);

      await drawLine(firstPage);
      await expectCanvasToContainDrawing(firstPage);
      await expectCanvasToContainDrawing(secondPage);

      await expect.poll(async () => compareCanvasPixels(
        await canvasPixelSnapshot(firstPage),
        await canvasPixelSnapshot(secondPage),
      ), {
        timeout: 15_000,
        intervals: [100, 250, 500, 1_000],
      }).toMatchObject({
        dimensionsMatch: true,
        pixelDataLengthMatch: true,
        differentPixelCount: 0,
      });
    } finally {
      await secondContext.close();
    }
  } finally {
    await firstContext.close();
  }
});
