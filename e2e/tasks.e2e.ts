import { expect, test } from '@playwright/test';
import { DEMO_TASKS } from '@/features/tasks/lib/demoSeed';
import { strings } from '@/shared/lib/strings';
import { andSync, createTask, newUser, openTab, signUp, taskRow, unlock } from './helpers';

test('a created, edited and completed task survives a reload', async ({ page }) => {
  const user = newUser();
  const title = page.getByLabel(strings.tasks.taskTitleInput);
  const description = page.getByLabel(strings.tasks.taskDescription);

  await signUp(page, user);
  await createTask(page, 'Draft title', 'Draft description');

  await andSync(page, async () => {
    await taskRow(page, 'Draft title').click();
    await title.fill('Final title');
    await title.press('Enter');
    await description.fill('Final description');
    await page.getByLabel(strings.common.close).click();
    await expect(taskRow(page, 'Final title')).toBeVisible();
  });

  await andSync(page, async () => {
    await taskRow(page, 'Final title').click();
    await page.getByRole('checkbox', { name: strings.tasks.markCompleted }).click();
    await expect(taskRow(page, 'Final title')).toHaveCount(0);
  });

  await page.reload();
  await unlock(page, user);
  await expect(taskRow(page, DEMO_TASKS[0].title)).toBeVisible();
  await expect(taskRow(page, 'Final title')).toHaveCount(0);

  await openTab(page, strings.nav.completed);
  await taskRow(page, 'Final title').click();
  await expect(title).toHaveValue('Final title');
  await expect(description).toHaveValue('Final description');
});
