import { expect, test } from '@playwright/test';
import { canvasDimensions, createPublicBoard } from './helpers';

test('creates and opens a public board from the home screen', async ({ page }) => {
  const title = `E2E board ${Date.now()}`;
  const boardId = await createPublicBoard(page, title);

  expect(boardId).not.toBe('');
  await expect(page.locator('canvas')).toBeVisible();
  await expect(page.getByRole('banner').getByText(title, { exact: true })).toBeVisible();
});

test('renders the canvas with surface background and dimensions matching its parent', async ({ page }) => {
  await createPublicBoard(page, `E2E canvas style ${Date.now()}`);

  const canvas = page.locator('canvas');
  await expect(canvas).toBeVisible();

  const canvasStyle = await canvas.evaluate((el: HTMLCanvasElement) => {
    const style = window.getComputedStyle(el);
    const parent = el.parentElement;
    const rect = el.getBoundingClientRect();
    const parentRect = parent?.getBoundingClientRect();
    return {
      backgroundColor: style.backgroundColor,
      borderTopWidth: style.borderTopWidth,
      borderRightWidth: style.borderRightWidth,
      borderBottomWidth: style.borderBottomWidth,
      borderLeftWidth: style.borderLeftWidth,
      paddingTop: style.paddingTop,
      paddingRight: style.paddingRight,
      paddingBottom: style.paddingBottom,
      paddingLeft: style.paddingLeft,
      marginTop: style.marginTop,
      marginRight: style.marginRight,
      marginBottom: style.marginBottom,
      marginLeft: style.marginLeft,
      boxShadow: style.boxShadow,
      rectMatchParent: parentRect !== undefined &&
        Math.abs(rect.width - parentRect.width) < 1 &&
        Math.abs(rect.height - parentRect.height) < 1,
    };
  });

  expect(canvasStyle.backgroundColor).toBe('rgb(255, 255, 255)');
  expect(canvasStyle.borderTopWidth).toBe('0px');
  expect(canvasStyle.borderRightWidth).toBe('0px');
  expect(canvasStyle.borderBottomWidth).toBe('0px');
  expect(canvasStyle.borderLeftWidth).toBe('0px');
  expect(canvasStyle.paddingTop).toBe('0px');
  expect(canvasStyle.paddingRight).toBe('0px');
  expect(canvasStyle.paddingBottom).toBe('0px');
  expect(canvasStyle.paddingLeft).toBe('0px');
  expect(canvasStyle.marginTop).toBe('0px');
  expect(canvasStyle.marginRight).toBe('0px');
  expect(canvasStyle.marginBottom).toBe('0px');
  expect(canvasStyle.marginLeft).toBe('0px');
  expect(canvasStyle.boxShadow).toContain('inset');
  expect(canvasStyle.rectMatchParent).toBe(true);

  await expect.poll(() => canvasDimensions(page)).toMatchObject({ matchParent: true });
});
