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
  await expect(page.getByRole('status')).toHaveText('接続済み');
  return result.board.id;
}

export async function openPublicBoard(page: Page, boardId: string): Promise<void> {
  await page.goto(`/?boardId=${encodeURIComponent(boardId)}`);
  await expect(page.locator('canvas')).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('接続済み');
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

export async function canvasDimensions(page: Page): Promise<{
  width: number;
  height: number;
  matchParent: boolean;
}> {
  return page.locator('canvas').evaluate((canvas: HTMLCanvasElement) => ({
    width: canvas.width,
    height: canvas.height,
    matchParent: canvas.width === canvas.parentElement?.clientWidth &&
      canvas.height === canvas.parentElement?.clientHeight,
  }));
}

export async function canvasPixelBounds(page: Page): Promise<{
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} | null> {
  return page.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Canvas 2D context is unavailable');
    }

    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let minX = canvas.width;
    let minY = canvas.height;
    let maxX = -1;
    let maxY = -1;
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index] === 0) continue;
      const pixelIndex = (index - 3) / 4;
      const x = pixelIndex % canvas.width;
      const y = Math.floor(pixelIndex / canvas.width);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }

    return maxX < 0 ? null : { minX, minY, maxX, maxY };
  });
}

export interface CanvasPixelSnapshot {
  width: number;
  height: number;
  pixels: string;
}

export async function canvasPixelSnapshot(page: Page): Promise<CanvasPixelSnapshot> {
  return page.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Canvas 2D context is unavailable');
    }

    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let binary = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < pixels.length; offset += chunkSize) {
      binary += String.fromCharCode(...pixels.subarray(offset, offset + chunkSize));
    }

    return {
      width: canvas.width,
      height: canvas.height,
      pixels: btoa(binary),
    };
  });
}

export function compareCanvasPixels(
  sender: CanvasPixelSnapshot,
  receiver: CanvasPixelSnapshot,
): {
  dimensionsMatch: boolean;
  pixelDataLengthMatch: boolean | null;
  senderWidth: number;
  senderHeight: number;
  receiverWidth: number;
  receiverHeight: number;
  differentPixelCount: number | null;
  firstDifference: {
    x: number;
    y: number;
    senderRgba: number[];
    receiverRgba: number[];
  } | null;
} {
  const dimensionsMatch = sender.width === receiver.width && sender.height === receiver.height;
  if (!dimensionsMatch) {
    return {
      dimensionsMatch,
      pixelDataLengthMatch: null,
      senderWidth: sender.width,
      senderHeight: sender.height,
      receiverWidth: receiver.width,
      receiverHeight: receiver.height,
      differentPixelCount: null,
      firstDifference: null,
    };
  }

  const senderPixels = Buffer.from(sender.pixels, 'base64');
  const receiverPixels = Buffer.from(receiver.pixels, 'base64');
  const pixelDataLengthMatch = senderPixels.length === receiverPixels.length;
  if (!pixelDataLengthMatch) {
    return {
      dimensionsMatch,
      pixelDataLengthMatch,
      senderWidth: sender.width,
      senderHeight: sender.height,
      receiverWidth: receiver.width,
      receiverHeight: receiver.height,
      differentPixelCount: null,
      firstDifference: null,
    };
  }

  let differentPixelCount = 0;
  let firstDifference: {
    x: number;
    y: number;
    senderRgba: number[];
    receiverRgba: number[];
  } | null = null;
  for (let offset = 0; offset < senderPixels.length; offset += 4) {
    if (
      senderPixels[offset] !== receiverPixels[offset] ||
      senderPixels[offset + 1] !== receiverPixels[offset + 1] ||
      senderPixels[offset + 2] !== receiverPixels[offset + 2] ||
      senderPixels[offset + 3] !== receiverPixels[offset + 3]
    ) {
      differentPixelCount += 1;
      if (firstDifference === null) {
        const pixelIndex = offset / 4;
        firstDifference = {
          x: pixelIndex % sender.width,
          y: Math.floor(pixelIndex / sender.width),
          senderRgba: Array.from(senderPixels.subarray(offset, offset + 4)),
          receiverRgba: Array.from(receiverPixels.subarray(offset, offset + 4)),
        };
      }
    }
  }

  return {
    dimensionsMatch,
    pixelDataLengthMatch,
    senderWidth: sender.width,
    senderHeight: sender.height,
    receiverWidth: receiver.width,
    receiverHeight: receiver.height,
    differentPixelCount,
    firstDifference,
  };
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
