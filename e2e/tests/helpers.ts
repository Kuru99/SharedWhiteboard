import { expect, Page } from '@playwright/test';

export async function createPublicBoard(page: Page, title: string): Promise<string> {
  await page.goto('/');
  await page.getByRole('button', { name: 'ホワイトボード一覧の表示切替' }).click();
  await page.getByRole('button', { name: /新規作成/ }).click();
  await page.getByPlaceholder('ボード名を入力...').fill(title);

  const creation = page.waitForResponse((response) =>
    response.url().endsWith('/api/boards/create') &&
    response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '作成', exact: true }).click();
  const response = await creation;
  expect(response.ok()).toBeTruthy();
  const result: { board: { id: string } } = await response.json();

  await expect(page.locator('canvas')).toBeVisible();
  await expect(page.getByRole('banner').getByText(title, { exact: true })).toBeVisible();
  return result.board.id;
}

export async function drawnPixelCount(page: Page): Promise<number> {
  return page.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Canvas 2D context is unavailable');
    }

    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let drawnPixels = 0;
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index] > 0) {
        drawnPixels += 1;
      }
    }
    return drawnPixels;
  });
}

export async function drawLine(page: Page): Promise<void> {
  const canvas = page.locator('canvas');
  const bounds = await canvas.boundingBox();
  if (!bounds) {
    throw new Error('Whiteboard canvas is not visible');
  }

  await page.locator('button[title="ペン"]').click();
  await page.mouse.move(bounds.x + bounds.width * 0.25, bounds.y + bounds.height * 0.45);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.75, bounds.y + bounds.height * 0.55, { steps: 8 });
  await page.mouse.up();
}

export async function expectCanvasToContainDrawing(page: Page): Promise<void> {
  await expect.poll(() => drawnPixelCount(page)).toBeGreaterThan(0);
}
