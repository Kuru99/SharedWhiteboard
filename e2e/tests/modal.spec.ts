import { expect, Page, test } from '@playwright/test';
import { createPublicBoard } from './helpers';

const SIDEBAR_LABEL = 'ホワイトボード一覧の表示切替';

async function openBoardList(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'ホーム' }).click();
  const sidebar = page.locator('aside.sidebar');
  if (!(await sidebar.evaluate((element) => element.classList.contains('open')))) {
    await page.getByRole('button', { name: SIDEBAR_LABEL }).click();
  }
  await expect(sidebar).toHaveClass(/open/);
}

async function createPrivateBoard(page: Page, title: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: SIDEBAR_LABEL }).click();
  await page.getByRole('button', { name: /新規作成/ }).click();
  await page.getByPlaceholder('ボード名を入力...').fill(title);
  await page.getByRole('button', { name: /プライベート/ }).click();

  const creation = page.waitForResponse((response) =>
    response.url().endsWith('/api/boards/create') &&
    response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '作成', exact: true }).click();
  expect((await creation).ok()).toBeTruthy();

  await expect(page.getByText('プライベートボードを作成しました')).toBeVisible();
  await page.getByRole('button', { name: 'ボードを開く →' }).click();
  await expect(page.locator('canvas')).toBeVisible();
}

async function isFocusInside(dialog: ReturnType<Page['getByRole']>): Promise<boolean> {
  return dialog.evaluate((element) => element.contains(document.activeElement));
}

async function getFocusableIndices(dialog: ReturnType<Page['getByRole']>): Promise<{
  count: number;
  activeIndex: number;
}> {
  return dialog.evaluate((element) => {
    const selector = [
      'a[href]',
      'area[href]',
      'button:not([disabled])',
      'input:not([disabled]):not([type="hidden"])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      'iframe',
      '[contenteditable="true"]',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',');
    const focusable = Array.from(element.querySelectorAll<HTMLElement>(selector)).filter((node) => {
      if (node.getAttribute('aria-disabled') === 'true') return false;
      if (node.getAttribute('aria-hidden') === 'true') return false;
      if (node.tabIndex < 0) return false;
      if (node.getClientRects().length === 0) return false;
      return getComputedStyle(node).visibility !== 'hidden';
    });
    return {
      count: focusable.length,
      activeIndex: focusable.indexOf(document.activeElement as HTMLElement),
    };
  });
}

async function focusElementAt(dialog: ReturnType<Page['getByRole']>, index: number): Promise<void> {
  await dialog.evaluate((element, targetIndex) => {
    const selector = [
      'a[href]',
      'area[href]',
      'button:not([disabled])',
      'input:not([disabled]):not([type="hidden"])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      'iframe',
      '[contenteditable="true"]',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',');
    const focusable = Array.from(element.querySelectorAll<HTMLElement>(selector)).filter((node) => {
      if (node.getAttribute('aria-disabled') === 'true') return false;
      if (node.getAttribute('aria-hidden') === 'true') return false;
      if (node.tabIndex < 0) return false;
      if (node.getClientRects().length === 0) return false;
      return getComputedStyle(node).visibility !== 'hidden';
    });
    const target = focusable[targetIndex];
    if (!target) throw new Error(`Focusable element at index ${targetIndex} was not found`);
    target.focus();
  }, index);
}

test('common modal traps focus, sets background inert, closes on Escape, and restores focus', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await createPrivateBoard(page, `E2E modal focus ${Date.now()}`);

  const inviteTrigger = page.getByRole('button', { name: '招待' });
  const dialog = page.getByRole('dialog', { name: '招待リンクを共有' });
  const root = page.locator('#root');

  await expect(root).not.toHaveAttribute('inert');
  await inviteTrigger.click();
  await expect(dialog).toBeVisible();
  await expect(root).toHaveAttribute('inert', '');
  await expect.poll(() => isFocusInside(dialog)).toBe(true);

  const initialFocusable = await getFocusableIndices(dialog);
  expect(initialFocusable.count).toBeGreaterThan(1);

  for (let i = 0; i < initialFocusable.count + 1; i += 1) {
    await page.keyboard.press('Tab');
    expect(await isFocusInside(dialog)).toBe(true);
  }

  for (let i = 0; i < initialFocusable.count + 1; i += 1) {
    await page.keyboard.press('Shift+Tab');
    expect(await isFocusInside(dialog)).toBe(true);
  }

  await focusElementAt(dialog, initialFocusable.count - 1);
  expect((await getFocusableIndices(dialog)).activeIndex).toBe(initialFocusable.count - 1);
  await page.keyboard.press('Tab');
  expect((await getFocusableIndices(dialog)).activeIndex).toBe(0);

  await focusElementAt(dialog, 0);
  expect((await getFocusableIndices(dialog)).activeIndex).toBe(0);
  await page.keyboard.press('Shift+Tab');
  expect((await getFocusableIndices(dialog)).activeIndex).toBe(initialFocusable.count - 1);

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(root).not.toHaveAttribute('inert');
  await expect(inviteTrigger).toBeFocused();
});

test('tutorial modal sets background inert and restores focus on Escape and close button', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');

  const tutorialTrigger = page.getByRole('button', { name: '操作チュートリアルを見る' });
  const dialog = page.getByRole('dialog', { name: '基本操作' });
  const header = page.getByRole('banner');
  const welcomeActions = page.locator('.welcome-actions');

  await expect(header).not.toHaveAttribute('inert');
  await expect(welcomeActions).not.toHaveAttribute('inert');

  await tutorialTrigger.click();
  await expect(dialog).toBeVisible();
  await expect(header).toHaveAttribute('inert', '');
  await expect(welcomeActions).toHaveAttribute('inert', '');
  await expect.poll(() => isFocusInside(dialog)).toBe(true);

  await page.keyboard.press('Tab');
  expect(await isFocusInside(dialog)).toBe(true);
  await page.keyboard.press('Shift+Tab');
  expect(await isFocusInside(dialog)).toBe(true);

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(header).not.toHaveAttribute('inert');
  await expect(welcomeActions).not.toHaveAttribute('inert');
  await expect(tutorialTrigger).toBeFocused();

  await tutorialTrigger.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(header).not.toHaveAttribute('inert');
  await expect(welcomeActions).not.toHaveAttribute('inert');
  await expect(tutorialTrigger).toBeFocused();
});

test('delete confirmation modal cancels safely and prevents duplicate requests while deleting', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const title = `E2E modal delete ${Date.now()}`;
  await createPublicBoard(page, title);
  await openBoardList(page);

  const boardItem = page.locator('.board-item').filter({ hasText: title }).first();
  const menuButton = boardItem.getByRole('button', { name: `「${title}」の操作メニュー` });
  const deleteMenuItem = boardItem.getByRole('button', { name: '削除', exact: true });
  const confirmDialog = page.getByRole('dialog', { name: 'ボードの削除確認' });

  await menuButton.click();
  await deleteMenuItem.click();
  await expect(confirmDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirmDialog).toHaveCount(0);
  await expect(boardItem).toBeVisible();

  await menuButton.click();
  await deleteMenuItem.click();
  await expect(confirmDialog).toBeVisible();
  await confirmDialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(confirmDialog).toHaveCount(0);
  await expect(boardItem).toBeVisible();

  let releaseDelete!: () => void;
  let deleteRequestCount = 0;
  const deleteGate = new Promise<void>((resolve) => {
    releaseDelete = resolve;
  });

  await page.route('**/api/boards/delete', async (route) => {
    deleteRequestCount += 1;
    await deleteGate;
    await route.continue();
  });

  await menuButton.click();
  await deleteMenuItem.click();
  await expect(confirmDialog).toBeVisible();

  const deleteResponse = page.waitForResponse((response) =>
    response.url().endsWith('/api/boards/delete') &&
    response.request().method() === 'POST',
  );
  await confirmDialog.getByRole('button', { name: '削除する', exact: true }).click();

  const deletingButton = confirmDialog.getByRole('button', { name: '削除中…' });
  await expect(deletingButton).toBeDisabled();
  await expect(confirmDialog.getByRole('button', { name: 'キャンセル', exact: true })).toBeDisabled();

  // Disabled blocks normal user clicks; also verify programmatic click events do not trigger a duplicate request.
  await deletingButton.evaluate((element) => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await page.keyboard.press('Escape');
  await expect(confirmDialog).toBeVisible();
  expect(deleteRequestCount).toBe(1);

  releaseDelete();
  expect((await deleteResponse).ok()).toBeTruthy();
  await page.unroute('**/api/boards/delete');

  await expect(confirmDialog).toHaveCount(0);
  await expect(boardItem).toHaveCount(0);
  expect(deleteRequestCount).toBe(1);
});
