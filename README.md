# SAYAF — 1.6.2 RC3

**الحالة: مرشح إصدار غير معتمد.** لا يوجد `package-lock.json` بعد (ينشئه مسار التحقق). لم يُشغَّل بعد: `npm ci`، وفحص أنواع الواجهة، وبناء Vite، واختبارات PostgreSQL.

## المتطلبات
- Node.js 22.12 أو أحدث (CI يستخدم Node 22).
- اتصال بالإنترنت لتثبيت الحزم.
- PostgreSQL اختياري. CI يستخدم الإصدار 17.

## البنية
- `apps/web`: الواجهة (React + TypeScript + Vite، PWA)
- `apps/api`: الخادم (Node + TypeScript) والترحيلات
- `packages/design-model`: نموذج التصميم
- `tests`، `scripts`، `.github/workflows`

## التشغيل
المشروع لا يتضمن الواجهة مبنية، فابنِها أولاً.

```
npm install        # أو npm ci عند وجود package-lock.json
npm run build
npm start          # http://localhost:3000
```
للتطوير: `npm start` في طرفية، و `npm run dev -w @sayaf/web` في أخرى.

## قاعدة البيانات
- **الافتراضي SQLite** في `DATA_DIR` (القيمة `./data`).
- **PostgreSQL** يُستخدم عند ضبط `DATABASE_URL`. الخادم موصول به، ولم يُختبر بعد على قاعدة فعلية.
- الترحيلات تُطبق عند بدء التشغيل. لا توجد أداة لنقل البيانات من SQLite إلى PostgreSQL.
- الملفات المرفوعة تبقى على القرص في `DATA_DIR/files` مع أي من القاعدتين.

## الإعدادات
انسخ `.env.example` إلى `.env`. المتغيرات: `PORT`، `DATA_DIR`، `NODE_ENV` (القيمة `production` تجعل الكوكيز Secure وتتطلب HTTPS)، `QUOTA_BYTES`، `MAX_FILES`، `TRUSTED_PROXIES`، `DATABASE_URL`. ولحد الإصدارات `MAX_VERSIONS` (100).

## التحقق
- محلياً (Linux أو macOS أو Git Bash): `bash scripts/rc-verify.sh`، ويتوقف عند أول فشل. السجلات في `reports/` والملخص في `reports/summary.txt`.
- أول تشغيل ينشئ `package-lock.json` ويثبت الإصدارات في `package.json`. احفظ هذه الملفات في المستودع.
- PostgreSQL: `PG_ADMIN_URL=postgres://USER:PASSWORD@HOST:5432 npm run test:postgres` (يحتاج `psql`). **يحذف ويعيد إنشاء** القواعد `sayaf_api` و`sayaf_hardening` و`sayaf_security`.

## GitHub Actions
1. أنشئ مستودعاً وارفع محتوى هذا المجلد، ومعه `.github` و`.gitignore` (GitHub Desktop أسهل للملفات المخفية).
2. يعمل مسار `verify` عند كل دفع، أو يدوياً من Actions ثم Run workflow.
3. اختبارات PostgreSQL تعمل فقط بعد نجاح التحقق الأساسي.
4. نزّل `sayaf-results` من صفحة التشغيل (يُرفع حتى عند الفشل). عند فشل التثبيت قد لا يحوي `package-lock.json`.

## قيود معروفة
- رفع SVG معطل.
- أثناء هجوم تخمين من عناوين كثيرة لا يمكن الدخول من جهاز جديد حتى تنتهي مدة الحد.
- إخفاء وجود البريد غير كامل دون تأكيد بالبريد الإلكتروني.
- تثبيت PWA على HTTPS لم يُختبر.
