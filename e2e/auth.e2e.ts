import { expect, test } from '@playwright/test';
import { strings } from '@/shared/lib/strings';
import { createTask, logIn, logInOnNewDevice, logOut, newUser, signUp, taskRow } from './helpers';

const TITLE = 'Encrypted task';
const DESCRIPTION = 'Only the password can open this';

test('tasks decrypt after logging back in, also on a new device', async ({ page, browser }) => {
  const user = newUser();
  await signUp(page, user);
  await createTask(page, TITLE, DESCRIPTION);

  await logOut(page);
  await logIn(page, user);
  await expect(taskRow(page, TITLE)).toBeVisible();

  const otherDevice = await logInOnNewDevice(browser, user);
  await taskRow(otherDevice, TITLE).click();
  await expect(otherDevice.getByLabel(strings.tasks.taskDescription)).toHaveValue(DESCRIPTION);
});
