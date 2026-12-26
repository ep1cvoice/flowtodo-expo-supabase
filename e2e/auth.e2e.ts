import { expect, test } from '@playwright/test';
import { strings } from '@/shared/lib/strings';
import { createTask, logIn, logOut, newUser, signUp, taskRow } from './helpers';

const TITLE = 'Encrypted task';
const DESCRIPTION = 'Only the password can open this';

test('tasks decrypt after logging back in, also on a new device', async ({ page, browser }) => {
  const user = newUser();
  await signUp(page, user);
  await createTask(page, TITLE, DESCRIPTION);

  await logOut(page);
  await logIn(page, user);
  await expect(taskRow(page, TITLE)).toBeVisible();

  // A clean browser has no local database or cached key: everything comes from Supabase and is
  // decrypted with nothing but the password.
  const newDevice = await browser.newContext();
  const otherPage = await newDevice.newPage();
  await otherPage.goto('/');
  await logIn(otherPage, user);
  await taskRow(otherPage, TITLE).click();
  await expect(otherPage.getByLabel(strings.tasks.taskDescription)).toHaveValue(DESCRIPTION);
  await newDevice.close();
});
