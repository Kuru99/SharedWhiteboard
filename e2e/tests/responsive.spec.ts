import { expect, Locator, Page, test, TestInfo } from '@playwright/test';
import {
  canvasDimensions,
  createPublicBoard,
  drawLine,
  drawnPixelCount,
  expectCanvasToContainDrawing,
} from './helpers';

const VIEWPORTS = [
  { width: 1280, height: 900, label: 'desktop' },
  { width: 900, height: 900, label: 'tablet-wide' },
  { width: 768, height: 900, label: 'tablet' },
  { width: 640, height: 900, label: 'tablet-narrow' },
  { width: 600, height: 900, label: 'mobile-wide' },
  { width: 375, height: 900, label: 'mobile' },
  { width: 320, height: 900, label: 'mobile-narrow' },
] as const;

const SIDEBAR_LABEL = 'ホワイトボード一覧の表示切替';

interface LayoutBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

function boxesOverlap(first: LayoutBox, second: LayoutBox): boolean {
  return first.x < second.x + second.width &&
    first.x + first.width > second.x &&
    first.y < second.y + second.height &&
    first.y + first.height > second.y;
}

async function expectWithinViewport(page: Page, locator: Locator): Promise<void> {
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  expect(box, `${await locator.toString()} should have a bounding box`).not.toBeNull();
  expect(viewport).not.toBeNull();
  if (!box || !viewport) return;

  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const dimensions = await page.evaluate(() => ({
    documentWidth: document.documentElement.scrollWidth,
    documentClientWidth: document.documentElement.clientWidth,
    bodyWidth: document.body.scrollWidth,
    bodyClientWidth: document.body.clientWidth,
  }));

  expect(dimensions.documentWidth).toBeLessThanOrEqual(dimensions.documentClientWidth + 1);
  expect(dimensions.bodyWidth).toBeLessThanOrEqual(dimensions.bodyClientWidth + 1);
}

async function expectToolbarLayering(page: Page, sidebarOpen: boolean): Promise<void> {
  const toolbar = page.locator('.toolbar');
  await expect(toolbar).toBeVisible();

  const result = await page.evaluate(({ sidebarOpen }) => {
    const toolbarElement = document.querySelector<HTMLElement>('.toolbar');
    if (!toolbarElement) return { overlaps: false, topmostIsSidebar: false, topmostIsToolbar: false };

    const toolbarBox = toolbarElement.getBoundingClientRect();
    const sidebarElement = document.querySelector<HTMLElement>('aside.sidebar');
    const sidebarBox = sidebarElement?.getBoundingClientRect();
    if (!sidebarOpen || !sidebarBox) {
      const point = {
        x: toolbarBox.left + toolbarBox.width / 2,
        y: toolbarBox.top + toolbarBox.height / 2,
      };
      const topmost = document.elementFromPoint(point.x, point.y);
      return {
        overlaps: false,
        topmostIsSidebar: false,
        topmostIsToolbar: Boolean(topmost?.closest('.toolbar')),
      };
    }

    const left = Math.max(toolbarBox.left, sidebarBox.left);
    const right = Math.min(toolbarBox.right, sidebarBox.right);
    const top = Math.max(toolbarBox.top, sidebarBox.top);
    const bottom = Math.min(toolbarBox.bottom, sidebarBox.bottom);
    if (left >= right || top >= bottom) {
      return { overlaps: false, topmostIsSidebar: false, topmostIsToolbar: false };
    }

    const topmost = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return {
      overlaps: true,
      topmostIsSidebar: Boolean(topmost?.closest('aside.sidebar')),
      topmostIsToolbar: Boolean(topmost?.closest('.toolbar')),
    };
  }, { sidebarOpen });

  if (sidebarOpen && result.overlaps) {
    expect(result.topmostIsSidebar).toBe(true);
    expect(result.topmostIsToolbar).toBe(false);
  } else if (!sidebarOpen) {
    expect(result.topmostIsToolbar).toBe(true);
  }
}

async function expectHeaderLayout(page: Page): Promise<void> {
  const header = page.getByRole('banner');
  await expect(header).toBeVisible();
  await expectWithinViewport(page, header);
  const headerBox = await header.boundingBox();
  expect(headerBox).not.toBeNull();

  const headerElements = await header.locator('.header-left > *, .header-actions > *:visible').evaluateAll((elements) =>
    elements.map((element) => {
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    }),
  );
  if (headerBox) {
    for (let index = 0; index < headerElements.length; index += 1) {
      const elementBox = headerElements[index];
      expect(elementBox.x, `header element ${index} should stay inside header left`).toBeGreaterThanOrEqual(headerBox.x - 1);
      expect(elementBox.y, `header element ${index} should stay inside header top`).toBeGreaterThanOrEqual(headerBox.y - 1);
      expect(
        elementBox.x + elementBox.width,
        `header element ${index} should stay inside header right`,
      ).toBeLessThanOrEqual(headerBox.x + headerBox.width + 1);
      expect(
        elementBox.y + elementBox.height,
        `header element ${index} should stay inside header bottom`,
      ).toBeLessThanOrEqual(headerBox.y + headerBox.height + 1);
    }
  }
  for (let firstIndex = 0; firstIndex < headerElements.length; firstIndex += 1) {
    for (let secondIndex = firstIndex + 1; secondIndex < headerElements.length; secondIndex += 1) {
      expect(
        boxesOverlap(headerElements[firstIndex], headerElements[secondIndex]),
        `header elements ${firstIndex} and ${secondIndex} should not overlap`,
      ).toBe(false);
    }
  }

  for (const button of await header.locator('button:visible').all()) {
    await expectWithinViewport(page, button);
    await expect(button).toBeEnabled();
  }
  await expect(header.locator('.status-indicator')).toHaveCount(0);
  await expect(header.getByText('Live', { exact: true })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
}

async function attachScreenshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await testInfo.attach(name, {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
}

async function clickSidebarBackdrop(page: Page): Promise<void> {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('Viewport size is unavailable');
  await page.locator('.sidebar-backdrop').click({ position: { x: viewport.width - 10, y: 10 } });
}

async function expectBoardListFits(page: Page, title: string): Promise<void> {
  const sidebar = page.locator('aside.sidebar');
  const boardItem = sidebar.locator('.board-item').filter({ hasText: title }).first();
  const boardTitle = boardItem.locator('.board-title');
  const deleteButton = boardItem.locator('.btn-delete');
  const boardSelector = sidebar.locator('.board-selector');

  await expect(sidebar).toHaveClass(/open/);
  await boardItem.scrollIntoViewIfNeeded();
  await expect(boardItem).toBeVisible();
  await expect(boardTitle).toHaveText(title);
  await expect(deleteButton).toBeEnabled();
  await expect.poll(async () => (await sidebar.boundingBox())?.x ?? Number.NEGATIVE_INFINITY)
    .toBeGreaterThanOrEqual(0);
  await expectWithinViewport(page, sidebar);
  await expectWithinViewport(page, boardItem);
  await expectWithinViewport(page, boardTitle);
  await expectWithinViewport(page, deleteButton);

  const listDimensions = await boardSelector.evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    overflowY: getComputedStyle(element).overflowY,
  }));
  expect(listDimensions.scrollWidth).toBeLessThanOrEqual(listDimensions.clientWidth + 1);
  expect(listDimensions.scrollHeight).toBeGreaterThanOrEqual(listDimensions.clientHeight);
  expect(['auto', 'scroll']).toContain(listDimensions.overflowY);

  const itemDimensions = await boardItem.evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(itemDimensions.scrollWidth).toBeLessThanOrEqual(itemDimensions.clientWidth + 1);
}

async function createPrivateBoard(page: Page, title: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: SIDEBAR_LABEL }).click();
  await page.getByRole('button', { name: /新規作成/ }).click();
  await page.getByPlaceholder('ボード名を入力...').fill(title);
  await page.getByRole('button', { name: 'プライベート', exact: true }).click();

  const creation = page.waitForResponse((response) =>
    response.url().endsWith('/api/boards/create') &&
    response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: '作成', exact: true }).click();
  const response = await creation;
  expect(response.ok()).toBeTruthy();

  await expect(page.getByText('プライベートボードを作成しました')).toBeVisible();
  await page.getByRole('button', { name: 'ボードを開く →' }).click();
  await expect(page.locator('canvas')).toBeVisible();
  await expect(page.getByRole('banner').getByText(title, { exact: true })).toBeVisible();
}

for (const viewport of VIEWPORTS) {
  test(`responsive layout remains usable at ${viewport.width}px (${viewport.label})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto('/');

    const sidebar = page.locator('aside.sidebar');
    const main = page.locator('.main-content > main');
    const sidebarToggle = page.getByRole('button', { name: SIDEBAR_LABEL });
    const longTitle = `E2E responsive board ${Date.now()} ${'長いボード名'.repeat(16)}`;

    await expectHeaderLayout(page);
    await expect(sidebarToggle).toHaveAttribute('aria-expanded', 'false');
    await attachScreenshot(page, testInfo, `home-${viewport.width}`);

    const closedMainBox = await main.boundingBox();
    expect(closedMainBox).not.toBeNull();
    await sidebarToggle.click();
    await expect(sidebar).toHaveClass(/open/);
    await expect(sidebarToggle).toHaveAttribute('aria-expanded', 'true');
    if (viewport.width > 900) {
      const openMainBox = await main.boundingBox();
      expect(openMainBox).not.toBeNull();
      if (closedMainBox && openMainBox) {
        await expect.poll(async () => (await main.boundingBox())?.width ?? 0)
          .toBeLessThan(closedMainBox.width);
      }
    } else {
      await expect(page.locator('.sidebar-backdrop')).toBeVisible();
      await expectWithinViewport(page, page.locator('.sidebar-backdrop'));
      await clickSidebarBackdrop(page);
      await expect(sidebar).toHaveClass(/closed/);
      await expect(page.locator('.sidebar-backdrop')).toHaveCount(0);
    }
    if (viewport.width > 900) {
      await sidebarToggle.click();
      await expect(sidebar).toHaveClass(/closed/);
      if (closedMainBox) {
        await expect.poll(async () => (await main.boundingBox())?.width ?? 0)
          .toBeGreaterThanOrEqual(closedMainBox.width - 1);
      }
    }

    const boardId = await createPublicBoard(page, longTitle);
    expect(boardId).not.toBe('');
    await expect(page.locator('canvas')).toBeVisible();
    await expectHeaderLayout(page);

    const titleChip = page.locator('.board-title-chip');
    await expect(titleChip).toHaveText(longTitle);
    await expectWithinViewport(page, titleChip);
    const titleChipDimensions = await titleChip.evaluate((element) => ({
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    }));
    expect(titleChipDimensions.scrollWidth).toBeGreaterThanOrEqual(titleChipDimensions.clientWidth);

    const boardUrlButton = page.getByRole('button', { name: 'ボードのURLをコピー' });
    await expect(boardUrlButton).toBeVisible();
    await expect(page.getByRole('banner').locator('.role-badge.editor')).toHaveText('✏️ 編集者');
    await expect(page.getByRole('banner').locator('.role-badge.editor')).toHaveAttribute('title', '編集者：描画できます');
    await expect(page.getByRole('button', { name: 'ホーム' })).toBeVisible();
    await expect(page.getByRole('button', { name: '更新' })).toBeVisible();

    const sidebarIsOpen = await sidebar.evaluate((element) => element.classList.contains('open'));
    if (!sidebarIsOpen) await sidebarToggle.click();
    await expectBoardListFits(page, longTitle);
    await expectToolbarLayering(page, viewport.width <= 900);
    await attachScreenshot(page, testInfo, `sidebar-open-${viewport.width}`);

    if (viewport.width <= 900) {
      await clickSidebarBackdrop(page);
      await expect(sidebar).toHaveClass(/closed/);
      await sidebarToggle.click();
      await expect(sidebar).toHaveClass(/open/);
      await page.locator('.board-item').filter({ hasText: longTitle }).first().click();
      await expect(sidebar).toHaveClass(/closed/);
      await expectToolbarLayering(page, false);
    } else {
      await sidebarToggle.click();
      await expect(sidebar).toHaveClass(/closed/);
      await expectToolbarLayering(page, false);
    }

    await expectHeaderLayout(page);
    await expectNoHorizontalOverflow(page);
    await attachScreenshot(page, testInfo, `board-open-${viewport.width}`);
  });
}

test('header controls expose accessible names including invite', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const title = `E2E responsive private ${Date.now()}`;
  await createPrivateBoard(page, title);

  await expect(page.getByRole('button', { name: SIDEBAR_LABEL })).toBeVisible();
  await expect(page.getByRole('button', { name: '招待' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'ホーム' })).toBeVisible();
  await expect(page.getByRole('button', { name: '更新' })).toBeVisible();
  await expectHeaderLayout(page);
});

const HEIGHT_VIEWPORTS = [
  { width: 844, height: 390, label: 'landscape-phone' },
  { width: 667, height: 375, label: 'small-landscape' },
  { width: 390, height: 844, label: 'portrait-phone' },
  { width: 320, height: 700, label: 'small-portrait' },
] as const;

async function expectCanvasMatchesParentAndViewport(page: Page): Promise<void> {
  const appContainer = page.locator('.app-container');
  const canvas = page.locator('canvas');
  await expect(appContainer).toBeVisible();
  await expect(canvas).toBeVisible();
  await expectWithinViewport(page, appContainer);
  await expectWithinViewport(page, canvas);
  await expect.poll(() => canvasDimensions(page)).toMatchObject({ matchParent: true });

  const displayMatchesParent = await canvas.evaluate((el: HTMLCanvasElement) => {
    const parent = el.parentElement;
    if (!parent) return false;
    const rect = el.getBoundingClientRect();
    const parentRect = parent.getBoundingClientRect();
    return Math.abs(rect.width - parentRect.width) < 1 &&
      Math.abs(rect.height - parentRect.height) < 1;
  });
  expect(displayMatchesParent).toBe(true);
}

for (const viewport of HEIGHT_VIEWPORTS) {
  test(`app and canvas fit within viewport at ${viewport.width}x${viewport.height} (${viewport.label})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await createPublicBoard(page, `E2E height ${viewport.width}x${viewport.height} ${Date.now()}`);

    await expectCanvasMatchesParentAndViewport(page);
    await expectNoHorizontalOverflow(page);
  });
}

test('canvas resizes with viewport height and orientation changes while preserving drawing', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await createPublicBoard(page, `E2E orientation ${Date.now()}`);
  await expectCanvasMatchesParentAndViewport(page);

  await drawLine(page);
  await expectCanvasToContainDrawing(page);
  const initialPixels = await drawnPixelCount(page);
  const initialDimensions = await canvasDimensions(page);

  await page.setViewportSize({ width: 844, height: 650 });
  await expectCanvasMatchesParentAndViewport(page);
  await expect.poll(async () => (await canvasDimensions(page)).height).toBeGreaterThan(initialDimensions.height);
  await expect.poll(() => drawnPixelCount(page)).toBe(initialPixels);

  const tallerDimensions = await canvasDimensions(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await expectCanvasMatchesParentAndViewport(page);
  await expect.poll(async () => {
    const next = await canvasDimensions(page);
    return next.width !== tallerDimensions.width && next.height !== tallerDimensions.height;
  }).toBe(true);
  await expect.poll(() => drawnPixelCount(page)).toBeGreaterThan(0);

  const portraitDimensions = await canvasDimensions(page);

  await page.setViewportSize({ width: 844, height: 390 });
  await expectCanvasMatchesParentAndViewport(page);
  await expect.poll(async () => {
    const next = await canvasDimensions(page);
    return (
      next.width > portraitDimensions.width &&
      next.height < portraitDimensions.height &&
      next.width === initialDimensions.width &&
      next.height === initialDimensions.height
    );
  }).toBe(true);
  await expect.poll(() => drawnPixelCount(page)).toBe(initialPixels);
});

async function expectToolbarAndSettingsPanelWithinViewport(page: Page): Promise<void> {
  const toolbar = page.locator('.toolbar');
  const settingsPanel = page.locator('.toolbar-settings');
  await expect(toolbar).toBeVisible();
  await expect(settingsPanel).toBeVisible();

  await expect.poll(async () => page.evaluate(() => {
    const toolbarEl = document.querySelector<HTMLElement>('.toolbar');
    const panelEl = document.querySelector<HTMLElement>('.toolbar-settings');
    if (!toolbarEl || !panelEl) return null;

    const tRect = toolbarEl.getBoundingClientRect();
    const pRect = panelEl.getBoundingClientRect();
    const pStyle = getComputedStyle(panelEl);
    const overlapsVertically = pRect.top < tRect.bottom - 1 && pRect.bottom > tRect.top + 1;
    const overlapsHorizontally = pRect.left < tRect.right - 1 && pRect.right > tRect.left + 1;
    const gapAbove = tRect.top - pRect.bottom;
    const gapBelow = pRect.top - tRect.bottom;
    const isAdjacentVertically = (gapAbove >= -1 && gapAbove <= 24) || (gapBelow >= -1 && gapBelow <= 24);

    return {
      toolbarInViewport: (
        tRect.left >= -1 &&
        tRect.top >= -1 &&
        tRect.right <= window.innerWidth + 1 &&
        tRect.bottom <= window.innerHeight + 1
      ),
      panelInViewport: (
        pRect.left >= -1 &&
        pRect.top >= -1 &&
        pRect.right <= window.innerWidth + 1 &&
        pRect.bottom <= window.innerHeight + 1
      ),
      overlapsToolbar: overlapsVertically && overlapsHorizontally,
      isAdjacentVertically,
      scrollable: (
        ['auto', 'scroll'].includes(pStyle.overflowY) &&
        ['auto', 'scroll'].includes(pStyle.overflowX)
      ),
    };
  })).toEqual({
    toolbarInViewport: true,
    panelInViewport: true,
    overlapsToolbar: false,
    isAdjacentVertically: true,
    scrollable: true,
  });
}

test('keeps settings panel usable and within viewport during dynamic resize', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await createPublicBoard(page, `E2E settings dynamic resize ${Date.now()}`);

  const settingsToggle = page.locator('.settings-toggle');
  const settingsPanel = page.locator('.toolbar-settings');
  const widthSlider = page.locator('#whiteboard-width');
  const colorButtons = ['#eb4d4b', '#6ab04c', '#22a6b3', '#be2edd'];

  await expect(settingsToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(settingsPanel).toBeHidden();

  await settingsToggle.click();
  await expect(settingsToggle).toHaveAttribute('aria-expanded', 'true');
  await expectToolbarAndSettingsPanelWithinViewport(page);

  const resizeSteps = [
    { width: 320, height: 700 },
    { width: 667, height: 375 },
    { width: 844, height: 390 },
    { width: 390, height: 844 },
  ] as const;

  for (let index = 0; index < resizeSteps.length; index += 1) {
    const step = resizeSteps[index];
    await page.setViewportSize({ width: step.width, height: step.height });
    await expect(settingsToggle).toHaveAttribute('aria-expanded', 'true');
    await expectToolbarAndSettingsPanelWithinViewport(page);
    await expectNoHorizontalOverflow(page);

    const colorButton = settingsPanel.locator(`button[aria-label="色 ${colorButtons[index]}"]`);
    await colorButton.click();
    await expect(colorButton).toHaveAttribute('aria-pressed', 'true');
    await expect(widthSlider).toBeVisible();
    await expect(widthSlider).toBeEnabled();
  }
});

test('switches toolbar layout cleanly when resizing across the 600px breakpoint', async ({ page }) => {
  const widths = [640, 600, 375, 640] as const;
  const colorSequence = ['#eb4d4b', '#6ab04c', '#22a6b3', '#f0932b'] as const;

  await page.setViewportSize({ width: widths[0], height: 900 });
  await createPublicBoard(page, `E2E breakpoint 600 ${Date.now()}`);

  const toolbar = page.locator('.toolbar');
  const settingsToggle = page.locator('.settings-toggle');
  const settingsPanel = page.locator('.toolbar-settings');

  for (let index = 0; index < widths.length; index += 1) {
    const width = widths[index];
    const isMobileLayout = width <= 600;
    const expectedBottom = isMobileLayout ? 8 : 16;

    await page.setViewportSize({ width, height: 900 });
    await expect(toolbar).toBeVisible();

    await expect.poll(async () => toolbar.evaluate((el) => {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return {
        bottom: Number.parseFloat(style.bottom),
        inViewport: (
          rect.left >= -1 &&
          rect.top >= -1 &&
          rect.right <= window.innerWidth + 1 &&
          rect.bottom <= window.innerHeight + 1
        ),
      };
    })).toMatchObject({
      bottom: expectedBottom,
      inViewport: true,
    });
    await expectNoHorizontalOverflow(page);

    await expect(settingsToggle).toBeVisible();
    await expect(settingsToggle).toBeEnabled();
    if ((await settingsToggle.getAttribute('aria-expanded')) === 'false') {
      await settingsToggle.click();
    }
    await expect(settingsToggle).toHaveAttribute('aria-expanded', 'true');
    await expectToolbarAndSettingsPanelWithinViewport(page);

    const colorButton = settingsPanel.locator(`button[aria-label="色 ${colorSequence[index]}"]`);
    await colorButton.click();
    await expect(colorButton).toHaveAttribute('aria-pressed', 'true');

    await settingsToggle.click();
    await expect(settingsToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(settingsPanel).toBeHidden();
    await settingsToggle.click();
    await expect(settingsToggle).toHaveAttribute('aria-expanded', 'true');
    await expectToolbarAndSettingsPanelWithinViewport(page);
  }
});
