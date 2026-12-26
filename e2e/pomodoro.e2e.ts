import { expect, test } from '@playwright/test';
import { strings } from '@/shared/lib/strings';
import { newUser, openTab, signUp } from './helpers';

// Regression for #107: the screen flashed white and jumped back to the task list.
test('the Pomodoro screen opens from Settings and stays open', async ({ page }) => {
  await signUp(page, newUser());

  await openTab(page, strings.nav.settings);
  await page.getByRole('link', { name: strings.nav.pomodoro }).click();

  await expect(page.getByText(strings.pomodoro.stats)).toBeVisible();
  await expect(page).toHaveURL(/\/pomodoro$/);
});
