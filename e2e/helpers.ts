import { expect, type Browser, type Page } from '@playwright/test';
import { DEMO_TASKS } from '@/features/tasks/lib/demoSeed';
import { strings } from '@/shared/lib/strings';

export interface TestUser {
  email: string;
  username: string;
  password: string;
}

/** A new account per test, so tests never see each other's data. */
export function newUser(): TestUser {
  return {
    email: `e2e-${crypto.randomUUID()}@example.com`,
    username: 'e2e-user',
    password: 'Passw0rd!',
  };
}

const createTaskButton = (page: Page) => page.getByRole('button', { name: strings.nav.createTask });

export const openTab = (page: Page, name: string) => page.getByRole('tab', { name }).click();

/** The key that decrypts the data lives in memory only, so every page load asks for it. */
export async function unlock(page: Page, user: TestUser) {
  await expect(page.getByText(strings.auth.unlock.title)).toBeVisible();
  await page.getByPlaceholder(strings.auth.unlock.passwordPlaceholder).fill(user.password);
  await page.getByText(strings.auth.unlock.submit, { exact: true }).click();
  await expect(createTaskButton(page)).toBeVisible();
}

/** Registers through the UI. Email confirmation is off locally, so the account opens at once. */
export async function signUp(page: Page, user: TestUser) {
  await page.goto('/register');
  await page.getByPlaceholder('Enter your email').fill(user.email);
  await page.getByPlaceholder('Enter your username').fill(user.username);
  await page.getByPlaceholder('Enter your password').fill(user.password);
  await page.getByPlaceholder('Confirm your password').fill(user.password);
  await page.getByText(strings.auth.register.submit, { exact: true }).click();
  await unlock(page, user);
  // A new account gets demo tasks; wait for them so they do not arrive in the middle of a test.
  await expect(taskRow(page, DEMO_TASKS[0].title)).toBeVisible();
}

export async function logIn(page: Page, user: TestUser) {
  await expect(page.getByText(strings.auth.login.title)).toBeVisible();
  await page.getByPlaceholder('Enter your email').fill(user.email);
  await page.getByPlaceholder('Enter your password').fill(user.password);
  await page.getByText('Sign in', { exact: true }).click();
  await expect(createTaskButton(page)).toBeVisible();
}

export async function logOut(page: Page) {
  await openTab(page, strings.nav.settings);
  await page.getByText(strings.auth.logOut, { exact: true }).click();
  await expect(page.getByText(strings.auth.login.title)).toBeVisible();
}

export const taskRow = (page: Page, title: string) => page.getByLabel(title, { exact: true });

/**
 * Runs something that changes a task and waits until the change is in Supabase. The screen
 * updates before the data is stored, so a reload in the same instant could lose it.
 */
export async function andSync(page: Page, change: () => Promise<void>) {
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/rpc/update_task_with_tags') && r.ok()),
    change(),
  ]);
  await expect(page.getByRole('button', { name: strings.sync.upToDate })).toBeVisible();
}

/** Fills in the create sheet; the task shows up in the list, with or without a connection. */
export async function addTask(page: Page, title: string, description: string) {
  await createTaskButton(page).click();
  await page.getByLabel(strings.tasks.taskTitleInput).fill(title);
  await page.getByLabel(strings.tasks.taskDescription).fill(description);
  await page.getByText(strings.form.addTask, { exact: true }).click();
  await expect(taskRow(page, title)).toBeVisible();
}

export const createTask = (page: Page, title: string, description: string) =>
  andSync(page, () => addTask(page, title, description));

/**
 * Logs in from a clean browser: no local database, no cached key. Whatever shows up there came
 * from Supabase and was decrypted with nothing but the password.
 */
export async function logInOnNewDevice(browser: Browser, user: TestUser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/');
  await logIn(page, user);
  return page;
}
