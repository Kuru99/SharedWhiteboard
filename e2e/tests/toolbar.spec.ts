import { expect, test } from '@playwright/test';
import { createPublicBoard, drawLine, drawnPixelCount } from './helpers';

async function expectToolbarWithinViewport(page: import('@playwright/test').Page): Promise<void> {
  const toolbar = page.locator('.toolbar');
  await expect(toolbar).toBeVisible();
  const metrics = await toolbar.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      position: style.position,
      bottomStyle: style.bottom,
    };
  });

  expect(metrics.left).toBeGreaterThanOrEqual(0);
  expect(metrics.top).toBeGreaterThanOrEqual(0);
  expect(metrics.right).toBeLessThanOrEqual(metrics.viewportWidth + 1);
  expect(metrics.bottom).toBeLessThanOrEqual(metrics.viewportHeight + 1);
  return;
}

async function expectToolbarBottomCentered(page: import('@playwright/test').Page): Promise<void> {
  const metrics = await page.locator('.toolbar').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      center: rect.left + rect.width / 2,
      viewportCenter: window.innerWidth / 2,
      bottomGap: window.innerHeight - rect.bottom,
    };
  });

  expect(Math.abs(metrics.center - metrics.viewportCenter)).toBeLessThanOrEqual(2);
  expect(metrics.bottomGap).toBeGreaterThan(0);
  expect(metrics.bottomGap).toBeLessThan(80);
}

async function ensureMoreMenuOpen(page: import('@playwright/test').Page): Promise<void> {
  const trigger = page.locator('.more-menu-toggle');
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') {
    await trigger.click();
  }
  await expect(page.locator('#toolbar-more-menu')).toBeVisible();
}

test('keeps toolbar visibility and movement lock controls usable', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await createPublicBoard(page, `E2E toolbar visibility ${Date.now()}`);

  await expect(page.locator('.toolbar')).toBeVisible();
  await expectToolbarBottomCentered(page);
  await ensureMoreMenuOpen(page);
  await page.getByRole('button', { name: 'ツールバーを非表示' }).click();
  await expect(page.locator('.toolbar')).toBeHidden();

  const restoreButton = page.getByRole('button', { name: 'ツールバーを表示' });
  const restoreBox = await restoreButton.boundingBox();
  expect(restoreBox).not.toBeNull();
  if (restoreBox) {
    expect(Math.abs(restoreBox.x + restoreBox.width / 2 - 640)).toBeLessThanOrEqual(2);
    expect(900 - restoreBox.y - restoreBox.height).toBeGreaterThan(0);
  }

  await restoreButton.click();
  await expect(page.locator('.toolbar')).toBeVisible();

  await ensureMoreMenuOpen(page);
  const lockButton = page.getByRole('button', { name: 'ツールバーの移動をロック' });
  await expect(lockButton).toHaveAttribute('aria-pressed', 'false');
  await lockButton.click();
  await expect(page.getByRole('button', { name: 'ツールバーの移動をロック解除' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'ツールバーの移動をロック解除' }).click();
  await expect(page.getByRole('button', { name: 'ツールバーの移動をロック' })).toHaveAttribute('aria-pressed', 'false');
});

test('opens and closes drawing settings without losing selections', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await createPublicBoard(page, `E2E toolbar settings ${Date.now()}`);

  const settingsToggle = page.locator('.settings-toggle');
  const settingsPanel = page.locator('.toolbar-settings');
  const colorButton = page.locator('button[aria-label="色 #eb4d4b"]');
  const widthSlider = page.locator('#whiteboard-width');

  await expect(settingsToggle).toHaveAttribute('aria-expanded', 'true');
  const mainToolbarHeight = await page.locator('.toolbar').evaluate((element) => element.getBoundingClientRect().height);
  const panelBox = await settingsPanel.boundingBox();
  expect(panelBox).not.toBeNull();
  if (panelBox) {
    expect(panelBox.x).toBeGreaterThanOrEqual(0);
    expect(panelBox.y).toBeGreaterThanOrEqual(0);
    expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(1280);
    expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(900);
  }
  await colorButton.click();
  await widthSlider.focus();
  await widthSlider.press('ArrowRight');
  await widthSlider.press('ArrowRight');
  await expect(widthSlider).toHaveValue('5');

  await settingsToggle.click();
  await expect(settingsToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(settingsPanel).toBeHidden();
  await expect(colorButton).toHaveAttribute('aria-pressed', 'true');
  await expect(widthSlider).toHaveValue('5');

  await settingsToggle.click();
  await expect(settingsPanel).toBeVisible();
  await ensureMoreMenuOpen(page);
  await page.getByRole('button', { name: 'ツールバーを拡大' }).click();
  await expect(page.locator('.scale-value')).toHaveText('110%');
  await ensureMoreMenuOpen(page);
  await page.getByRole('button', { name: 'ツールバーを縮小' }).click();
  await expect(page.locator('.scale-value')).toHaveText('100%');
  expect(await page.locator('.toolbar').evaluate((element) => element.getBoundingClientRect().height)).toBe(mainToolbarHeight);
});

test('keeps the main toolbar in one row without horizontal scrolling on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await createPublicBoard(page, `E2E toolbar row ${Date.now()}`);

  await expectToolbarBottomCentered(page);
  await expectToolbarWithinViewport(page);
  const rowMetrics = await page.locator('.toolbar-primary').evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    childCenterYs: Array.from(element.children).map((child) => {
      const rect = child.getBoundingClientRect();
      return rect.top + rect.height / 2;
    }),
  }));
  expect(rowMetrics.scrollWidth).toBeLessThanOrEqual(rowMetrics.clientWidth + 1);
  expect(rowMetrics.scrollHeight).toBe(rowMetrics.clientHeight);
  const centerYRange = Math.max(...rowMetrics.childCenterYs) - Math.min(...rowMetrics.childCenterYs);
  expect(centerYRange).toBeLessThanOrEqual(2);
});

test('starts with settings closed on mobile and keeps the toolbar inside the viewport after resize', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await createPublicBoard(page, `E2E toolbar mobile ${Date.now()}`);

  const settingsToggle = page.locator('.settings-toggle');
  await expect(settingsToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.toolbar-settings')).toBeHidden();
  await expectToolbarWithinViewport(page);

  const toolbarStyle = await page.locator('.toolbar').evaluate((element) => {
    const style = getComputedStyle(element);
    return { position: style.position, bottom: style.bottom };
  });
  expect(toolbarStyle.position).toBe('fixed');
  expect(Number.parseFloat(toolbarStyle.bottom)).toBeGreaterThan(0);

  await ensureMoreMenuOpen(page);
  const lockButton = page.getByRole('button', { name: 'ツールバーの移動をロック' });
  await lockButton.click();
  const toolbarBox = await page.locator('.toolbar').boundingBox();
  expect(toolbarBox).not.toBeNull();
  if (toolbarBox) {
    await page.mouse.move(toolbarBox.x + toolbarBox.width - 2, toolbarBox.y + 2);
    await page.mouse.down();
    await page.mouse.move(toolbarBox.x - 500, toolbarBox.y - 500, { steps: 4 });
    await page.mouse.up();
  }
  await expectToolbarWithinViewport(page);

  await settingsToggle.click();
  await expect(page.locator('.toolbar-settings')).toBeVisible();
  await settingsToggle.click();
  await expect(page.locator('.toolbar-settings')).toBeHidden();

  await page.setViewportSize({ width: 320, height: 700 });
  await expectToolbarWithinViewport(page);
});

test('keeps the existing drawing tools and actions available', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await createPublicBoard(page, `E2E toolbar actions ${Date.now()}`);

  for (const name of ['ペン', '消しゴム', 'テキスト入力']) {
    const button = page.getByRole('button', { name });
    await expect(button).toBeVisible();
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
  }

  await expect(page.getByRole('button', { name: '元に戻す' })).toBeEnabled();
  await ensureMoreMenuOpen(page);
  await expect(page.getByRole('button', { name: '全消去' })).toBeEnabled();

  await page.getByRole('button', { name: 'ペン' }).click();
  await drawLine(page);
  await page.getByRole('button', { name: '元に戻す' }).click();
  await expect.poll(() => drawnPixelCount(page)).toBe(0);
});

test('does not render editing toolbar for a viewer session', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'ホワイトボード一覧の表示切替' }).click();
  await page.getByRole('button', { name: /新規作成/ }).click();
  await page.getByPlaceholder('ボード名を入力...').fill(`E2E toolbar viewer ${Date.now()}`);
  await page.getByRole('button', { name: /プライベート/ }).click();

  const creation = page.waitForResponse((response) =>
    response.url().endsWith('/api/boards/create') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '作成', exact: true }).click();
  const response = await creation;
  expect(response.ok()).toBeTruthy();
  const result: {
    board: {
      id: string;
      view_password: string;
    };
  } = await response.json();
  await expect(page.getByText('プライベートボードを作成しました')).toBeVisible();
  await page.getByRole('button', { name: 'ボードを開く →' }).click();
  await expect(page.locator('canvas')).toBeVisible();

  const browser = page.context().browser();
  expect(browser).not.toBeNull();
  if (!browser) return;
  const viewerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const viewerPage = await viewerContext.newPage();
  try {
    await viewerPage.goto(`/?boardId=${encodeURIComponent(result.board.id)}`);
    await viewerPage.locator('#board-password').fill(result.board.view_password);
    await viewerPage.getByRole('button', { name: '入室する' }).click();
    await expect(viewerPage.locator('canvas')).toBeVisible();
    await expect(viewerPage.getByRole('banner').locator('.role-badge.viewer')).toHaveText('閲覧者');
    await expect(viewerPage.getByRole('banner').locator('.role-badge.viewer')).toHaveAttribute('title', '閲覧者：閲覧のみ可能');
    await expect(viewerPage.getByText('閲覧専用モード（描画はできません）')).toHaveCount(0);
    await expect(viewerPage.locator('.toolbar')).toHaveCount(0);
  } finally {
    await viewerContext.close();
  }
});

const SETTINGS_HEIGHT_VIEWPORTS = [
  { width: 844, height: 390, label: 'landscape-phone' },
  { width: 667, height: 375, label: 'small-landscape' },
  { width: 390, height: 844, label: 'portrait-phone' },
  { width: 320, height: 700, label: 'small-portrait' },
] as const;

async function expectSettingsPanelAndToolbarFit(page: import('@playwright/test').Page): Promise<void> {
  const toolbar = page.locator('.toolbar');
  const settingsPanel = page.locator('.toolbar-settings');
  await expect(toolbar).toBeVisible();
  await expect(settingsPanel).toBeVisible();
  await expectToolbarWithinViewport(page);

  const metrics = await page.evaluate(() => {
    const toolbarEl = document.querySelector<HTMLElement>('.toolbar');
    const panelEl = document.querySelector<HTMLElement>('.toolbar-settings');
    if (!toolbarEl || !panelEl) return null;
    const tRect = toolbarEl.getBoundingClientRect();
    const pRect = panelEl.getBoundingClientRect();
    const pStyle = getComputedStyle(panelEl);
    const overlapsVertically = pRect.top < tRect.bottom - 1 && pRect.bottom > tRect.top + 1;
    const overlapsHorizontally = pRect.left < tRect.right - 1 && pRect.right > tRect.left + 1;
    return {
      panel: { left: pRect.left, top: pRect.top, right: pRect.right, bottom: pRect.bottom },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      overlapsToolbar: overlapsVertically && overlapsHorizontally,
      overflowY: pStyle.overflowY,
      overflowX: pStyle.overflowX,
    };
  });

  expect(metrics).not.toBeNull();
  if (!metrics) return;
  expect(metrics.panel.left).toBeGreaterThanOrEqual(-1);
  expect(metrics.panel.top).toBeGreaterThanOrEqual(-1);
  expect(metrics.panel.right).toBeLessThanOrEqual(metrics.viewport.width + 1);
  expect(metrics.panel.bottom).toBeLessThanOrEqual(metrics.viewport.height + 1);
  expect(metrics.overlapsToolbar).toBe(false);
  expect(['auto', 'scroll']).toContain(metrics.overflowY);
  expect(['auto', 'scroll']).toContain(metrics.overflowX);
}

for (const viewport of SETTINGS_HEIGHT_VIEWPORTS) {
  test(`keeps settings panel and toolbar usable at ${viewport.width}x${viewport.height} (${viewport.label})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await createPublicBoard(page, `E2E settings height ${viewport.width}x${viewport.height} ${Date.now()}`);

    const toolbar = page.locator('.toolbar');
    const settingsToggle = page.locator('.settings-toggle');
    const settingsPanel = page.locator('.toolbar-settings');

    const initialHeight = await toolbar.evaluate((el) => el.getBoundingClientRect().height);
    if ((await settingsToggle.getAttribute('aria-expanded')) === 'false') {
      await settingsToggle.click();
    }
    await expect(settingsToggle).toHaveAttribute('aria-expanded', 'true');
    await expectSettingsPanelAndToolbarFit(page);
    expect(await toolbar.evaluate((el) => el.getBoundingClientRect().height)).toBe(initialHeight);

    const colorButton = settingsPanel.locator('button[aria-label="色 #eb4d4b"]');
    await colorButton.click();
    await expect(colorButton).toHaveAttribute('aria-pressed', 'true');

    await settingsToggle.click();
    await expect(settingsToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(settingsPanel).toBeHidden();
    expect(await toolbar.evaluate((el) => el.getBoundingClientRect().height)).toBe(initialHeight);
  });
}

test('preserves settings open state and keeps panel inside viewport when rotating from landscape to portrait', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await createPublicBoard(page, `E2E settings rotate ${Date.now()}`);

  const settingsToggle = page.locator('.settings-toggle');
  await expect(settingsToggle).toHaveAttribute('aria-expanded', 'true');
  await expectSettingsPanelAndToolbarFit(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(settingsToggle).toHaveAttribute('aria-expanded', 'true');
  await expectSettingsPanelAndToolbarFit(page);
});
