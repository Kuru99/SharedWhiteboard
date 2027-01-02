import { expect, test } from '@playwright/test';
import { createPublicBoard } from './helpers';

const SIDEBAR_LABEL = 'ホワイトボード一覧の表示切替';

async function openBoardList(page: Parameters<typeof createPublicBoard>[0]): Promise<void> {
  await page.getByRole('button', { name: 'ホーム' }).click();
  const sidebar = page.locator('aside.sidebar');
  if (!(await sidebar.evaluate((element) => element.classList.contains('open')))) {
    await page.getByRole('button', { name: SIDEBAR_LABEL }).click();
  }
  await expect(sidebar).toHaveClass(/open/);
}

test('shows visibility and the last updated time for each board', async ({ page }) => {
  const publicTitle = `E2E selector public ${Date.now()}`;
  const privateTitle = `E2E selector private ${Date.now()}`;
  await createPublicBoard(page, publicTitle);
  await openBoardList(page);

  await page.getByRole('button', { name: /新規作成/ }).click();
  await page.getByPlaceholder('ボード名を入力...').fill(privateTitle);
  await page.getByRole('button', { name: /プライベート/ }).click();
  const creation = page.waitForResponse((response) =>
    response.url().endsWith('/api/boards/create') &&
    response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '作成', exact: true }).click();
  expect((await creation).ok()).toBeTruthy();

  const updatedAtPattern = /\d{4}\/\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}/;
  const publicItem = page.locator('.board-item').filter({ hasText: publicTitle }).first();
  await expect(publicItem).toContainText('公開');
  await expect(publicItem.locator('.board-updated-at')).toHaveText(updatedAtPattern);
  await expect(publicItem.locator('.board-updated-at')).not.toContainText('更新日時不明');

  const privateItem = page.locator('.board-item').filter({ hasText: privateTitle }).first();
  await expect(privateItem).toContainText('非公開');
  await expect(privateItem.locator('.board-updated-at')).toHaveText(updatedAtPattern);
});

test('selects a board with the keyboard and exposes its selected state', async ({ page }) => {
  const title = `E2E selector keyboard ${Date.now()}`;
  await createPublicBoard(page, title);
  await openBoardList(page);

  const selectButton = page.getByRole('button', { name: `${title}（公開）` });
  await selectButton.focus();
  await page.keyboard.press('Enter');

  await expect(page.locator('aside.sidebar')).toHaveClass(/closed/);
  await expect(page.locator('canvas')).toBeVisible();
  await page.getByRole('button', { name: SIDEBAR_LABEL }).click();
  await expect(page.locator('aside.sidebar')).toHaveClass(/open/);
  await expect(selectButton).toHaveAttribute('aria-pressed', 'true');
  await expect(selectButton.locator('xpath=..')).toHaveClass(/active/);
});

test('keeps a board after cancelling deletion and removes it after confirmation', async ({ page }) => {
  const title = `E2E selector delete ${Date.now()}`;
  await createPublicBoard(page, title);
  await openBoardList(page);

  const boardItem = page.locator('.board-item').filter({ hasText: title }).first();
  const menuButton = boardItem.getByRole('button', { name: `「${title}」の操作メニュー` });
  const deleteMenuItem = boardItem.getByRole('button', { name: '削除', exact: true });
  const confirmDialog = page.getByRole('dialog', { name: 'ボードの削除確認' });

  await menuButton.click();
  await deleteMenuItem.click();
  await expect(confirmDialog).toBeVisible();
  await confirmDialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(confirmDialog).toBeHidden();
  await expect(boardItem).toBeVisible();

  await menuButton.click();
  await deleteMenuItem.click();
  await expect(confirmDialog).toBeVisible();
  const deletion = page.waitForResponse((response) =>
    response.url().endsWith('/api/boards/delete') &&
    response.request().method() === 'POST',
  );
  await confirmDialog.getByRole('button', { name: '削除する', exact: true }).click();
  const response = await deletion;
  expect(response.ok()).toBeTruthy();
  await expect(confirmDialog).toBeHidden();
  await expect(boardItem).toHaveCount(0);
});
