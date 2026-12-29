import { expect, test } from '@playwright/test';
import { createPublicBoard } from './helpers';

test('creates and opens a public board from the home screen', async ({ page }) => {
  const title = `E2E board ${Date.now()}`;
  const boardId = await createPublicBoard(page, title);

  expect(boardId).not.toBe('');
  await expect(page.locator('canvas')).toBeVisible();
  await expect(page.getByRole('banner').getByText(title, { exact: true })).toBeVisible();
});
