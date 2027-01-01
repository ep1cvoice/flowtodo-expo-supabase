import { expect, test } from '@playwright/test';
import { strings } from '@/shared/lib/strings';
import { addTask, andSync, logInOnNewDevice, newUser, signUp, taskRow } from './helpers';

const TITLE = 'Offline task';
const DESCRIPTION = 'Written without a connection';

test('a task created offline reaches the server once the connection is back', async ({
  page,
  context,
  browser,
}) => {
  // Where `navigator.connection` exists (Chrome), NetInfo listens to its `change` event, which
  // Playwright's offline mode does not fire. Without it the app relies on the `online` and
  // `offline` events, as it does in Safari and Firefox.
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'connection', { get: () => undefined });
  });

  const user = newUser();
  await signUp(page, user);

  await context.setOffline(true);
  await addTask(page, TITLE, DESCRIPTION);
  await expect(page.getByRole('button', { name: strings.sync.offline(1) })).toBeVisible();

  await andSync(page, () => context.setOffline(false));

  const otherDevice = await logInOnNewDevice(browser, user);
  await taskRow(otherDevice, TITLE).click();
  await expect(otherDevice.getByLabel(strings.tasks.taskDescription)).toHaveValue(DESCRIPTION);
});
