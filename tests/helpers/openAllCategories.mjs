export async function openAllCategories(page) {
  await page.locator('.bottom-nav').getByRole('button', { name: '카테고리', exact: true }).tap();
  await page.locator('.record-timeline').getByRole('button', { name: '전체 카테고리', exact: true }).tap();
  const dialog = page.getByRole('dialog', { name: '전체 카테고리', exact: true });
  await dialog.waitFor();
  return dialog;
}
