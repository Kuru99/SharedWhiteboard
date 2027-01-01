import { expect, test } from '@playwright/test';
import {
  canvasDimensions,
  canvasPixelBounds,
  createPublicBoard,
  drawnPixelCount,
  openPublicBoard,
} from './helpers';

test('resizes the canvas with the viewport and sidebar without moving the drawing', async ({ page }) => {
  const boardId = await createPublicBoard(page, `E2E resize ${Date.now()}`);
  await openPublicBoard(page, boardId);
  const canvas = page.locator('canvas');
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error('Whiteboard canvas is not visible');
  await page.locator('button[title="ペン"]').click();
  await page.mouse.move(bounds.x + bounds.width * 0.1, bounds.y + bounds.height * 0.45);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.5, bounds.y + bounds.height * 0.55, { steps: 8 });
  await page.mouse.up();

  const originalBounds = await canvasPixelBounds(page);
  expect(originalBounds).not.toBeNull();
  const originalDrawnPixels = await drawnPixelCount(page);
  expect(originalDrawnPixels).toBeGreaterThan(0);

  const originalDimensions = await canvasDimensions(page);
  await page.setViewportSize({ width: 1000, height: 760 });
  await expect.poll(() => canvasDimensions(page)).toMatchObject({ matchParent: true });
  await expect.poll(async () => {
    const dimensions = await canvasDimensions(page);
    return dimensions.width !== originalDimensions.width || dimensions.height !== originalDimensions.height;
  }).toBe(true);
  await expect.poll(() => canvasPixelBounds(page)).toEqual(originalBounds);
  await expect.poll(() => drawnPixelCount(page)).toBe(originalDrawnPixels);

  const resizedDimensions = await canvasDimensions(page);
  await page.getByRole('button', { name: 'ホワイトボード一覧の表示切替' }).click();
  await expect(page.locator('aside.sidebar')).toHaveClass(/open/);
  await expect.poll(() => canvasDimensions(page)).toMatchObject({
    matchParent: true,
    width: resizedDimensions.width,
    height: resizedDimensions.height,
  });
  await expect.poll(() => canvasPixelBounds(page)).toEqual(originalBounds);
  await expect.poll(() => drawnPixelCount(page)).toBe(originalDrawnPixels);

  await page.getByRole('button', { name: 'ホワイトボード一覧の表示切替' }).click();
  await expect(page.locator('aside.sidebar')).toHaveClass(/closed/);
  await expect.poll(() => canvasDimensions(page)).toMatchObject({
    matchParent: true,
    width: resizedDimensions.width,
    height: resizedDimensions.height,
  });
  await expect.poll(() => canvasPixelBounds(page)).toEqual(originalBounds);
  await expect.poll(() => drawnPixelCount(page)).toBe(originalDrawnPixels);
});
