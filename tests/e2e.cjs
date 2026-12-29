const { chromium, devices } = require('playwright');
const { spawn } = require('node:child_process'); const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os');
(async () => {
  const server = spawn('node', ['--experimental-sqlite', '--experimental-strip-types', 'apps/api/server.ts'],
    { env: { ...process.env, PORT: '3999', DATA_DIR: fs.mkdtempSync(os.tmpdir() + '/e-') } });
  let browser;
  try {
    await new Promise(r => server.stdout.once('data', r));
    browser = await chromium.launch();
    for (const [label, opts] of [['desktop', { viewport: { width: 1280, height: 800 } }], ['phone', devices['Pixel 7']]]) {
      const page = await (await browser.newContext(opts)).newPage(); page.setDefaultTimeout(5000);
      const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => d.accept());
      const click = n => page.getByRole('button', { name: n, exact: true }).click();
      const see = s => page.getByText(s, { exact: true }).first().waitFor();
      await page.goto('http://localhost:3999');
      await page.getByPlaceholder('البريد الإلكتروني').fill(label + '@x.co');
      await page.getByPlaceholder(/كلمة المرور/).fill('password123');
      await click('إنشاء حساب'); await click('خروج'); await page.getByPlaceholder('البريد الإلكتروني').fill(label + '@x.co'); await page.getByPlaceholder(/كلمة المرور/).fill('password123'); await click('دخول');
      await page.getByPlaceholder('اسم المشروع').fill('متجر'); await click('إنشاء مشروع');
      await page.locator('textarea').fill('ملاحظة أولى'); await see('تم الحفظ');
      await page.reload(); await click('فتح');
      await page.waitForFunction(() => document.querySelector('textarea')?.value === 'ملاحظة أولى');
      await page.getByLabel('اسم المشروع').fill('متجر جديد'); await click('حفظ الاسم'); await see('تم الحفظ').catch(() => {});
      await page.locator('input[type=file]').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) });
      await see('logo.png'); await page.locator('li', { hasText: 'logo.png' }).getByRole('button').click(); await see('logo.png').then(() => page.getByText('logo.png').waitFor({ state: 'detached' }));
      const other = await page.context().newPage(); await other.goto('http://localhost:3999');
      await other.getByRole('button', { name: 'فتح', exact: true }).first().click(); await other.locator('textarea').waitFor();
      await page.locator('textarea').fill('من التبويب الأول'); await page.waitForTimeout(1500);
      await other.locator('textarea').fill('من التبويب الثاني'); await other.getByRole('alert').waitFor();
      other.on('dialog', d => d.accept()); await other.getByRole('button', { name: 'تحميل آخر نسخة' }).click();
      await other.waitForFunction(() => document.querySelector('textarea').value === 'من التبويب الأول'); await other.close();
      const rows = page.locator('ul.versions li'), box = page.locator('textarea');
      for (const text of ['إصدار أ', 'إصدار ب']) {
        const n = await rows.count(); await box.fill(text); await click('حفظ إصدار');
        await page.waitForFunction(c => document.querySelectorAll('ul.versions li').length > c, n);
      }
      await rows.nth(1).getByRole('button', { name: 'استعادة' }).click();
      await page.waitForFunction(() => document.querySelector('textarea').value === 'إصدار أ');
      const total = await rows.count(); await rows.nth(0).getByRole('button', { name: 'حذف' }).click();
      await page.waitForFunction(c => document.querySelectorAll('ul.versions li').length === c - 1, total);
      assert.equal(await box.inputValue(), 'إصدار أ');
      await click('English'); assert.equal(await page.locator('html').getAttribute('dir'), 'ltr');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await click('Back to projects'); await see('متجر جديد');
      await click('Duplicate'); await see('متجر جديد (2)');
      await page.screenshot({ path: `tests/${label}.png` });
      await click('العربية'); assert.deepEqual(errors, []); console.log('PASS', label);
    }
  } finally { await browser?.close(); server.kill(); }
})().catch(e => { console.error(e.message.slice(0, 600)); process.exit(1); });
