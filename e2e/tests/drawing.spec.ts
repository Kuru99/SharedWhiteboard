import { expect, test } from '@playwright/test';
import { createPublicBoard, drawLine, drawnPixelCount, expectCanvasToContainDrawing } from './helpers';

test('draws a visible line on the canvas with a mouse drag', async ({ page }) => {
  await createPublicBoard(page, `E2E drawing ${Date.now()}`);

  await drawLine(page);
  await expectCanvasToContainDrawing(page);
});

test('undo removes the line drawn by the current user', async ({ page }) => {
  await createPublicBoard(page, `E2E undo ${Date.now()}`);

  await drawLine(page);
  await expectCanvasToContainDrawing(page);
  await page.locator('button[title="元に戻す"]').click();

  await expect.poll(() => drawnPixelCount(page)).toBe(0);
});
