// Shared test steps for the log-in screen (against the fake GitHub server only).
export const TOKEN = 'test-token-0123456789abcdef';

// First visit on a new device: GitHub access key + passphrase. If the repository is empty,
// the screen asks for the passphrase again and creates a new library.
export async function firstLogin(page, { pass, token = TOKEN, owner = 'tester', create = true, remember = true } = {}) {
  await page.locator('input[name=token]').fill(token);
  await page.locator('#sp').fill(pass);
  await page.getByText('More options').click();
  await page.locator('input[name=owner]').fill(owner);
  if (!remember) await page.locator('#remember').uncheck();
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  if (create) {
    await page.locator('#sp2').waitFor();
    await page.locator('#sp2').fill(pass);
    await page.getByRole('button', { name: 'Create my library' }).click();
  }
  await page.locator('.topbar').waitFor({ timeout: 20000 });
}
