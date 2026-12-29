import { expect, test } from '@playwright/test';
import { createPublicBoard, drawLine, expectCanvasToContainDrawing } from './helpers';

test('synchronizes a drawn line to an independent browser context over WebSocket', async ({ browser, page }) => {
  const boardId = await createPublicBoard(page, `E2E sync ${Date.now()}`);
  const secondContext = await browser.newContext();
  try {
    const secondPage = await secondContext.newPage();
    const webSocketConnected = secondPage.waitForEvent('websocket', {
      predicate: (socket) => socket.url().includes(`/ws?boardId=${boardId}`),
    });
    await secondPage.goto(`/?boardId=${encodeURIComponent(boardId)}`);
    await expect(secondPage.locator('canvas')).toBeVisible();
    await webSocketConnected;

    await drawLine(page);
    await expectCanvasToContainDrawing(page);
    await expectCanvasToContainDrawing(secondPage);
  } finally {
    await secondContext.close();
  }
});
