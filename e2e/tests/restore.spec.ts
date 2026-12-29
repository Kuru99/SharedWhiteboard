import { expect, test } from '@playwright/test';
import { createPublicBoard, drawLine, expectCanvasToContainDrawing } from './helpers';

test('restores saved drawing after reloading the board', async ({ page }) => {
  await createPublicBoard(page, `E2E restore ${Date.now()}`);

  await drawLine(page);
  await expectCanvasToContainDrawing(page);

  await page.reload();
  await page.locator('canvas').waitFor({ state: 'visible' });
  await expectCanvasToContainDrawing(page);
});
