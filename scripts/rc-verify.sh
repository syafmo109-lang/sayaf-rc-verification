#!/usr/bin/env bash
# Run on a machine with internet access: bash scripts/rc-verify.sh
# Stops at the first failure. "ALL CHECKS PASSED" is printed only if every check succeeded.
set -Eeuo pipefail
cd "$(dirname "$0")/.."
rm -rf reports; mkdir -p reports

step() { # step <name> <command...>
  local name="$1"; shift
  echo "== $name"
  if "$@" 2>&1 | tee "reports/$name.log"; then
    echo "PASS $name" >> reports/summary.txt
  else
    echo "FAIL $name" | tee -a reports/summary.txt
    exit 1
  fi
}

# replace version ranges with the versions just resolved
pin_versions() {
  node -e '
const fs=require("fs"), lock=require("./package-lock.json").packages;
for (const dir of ["", "apps/web"]) { const f=(dir?dir+"/":"")+"package.json", p=JSON.parse(fs.readFileSync(f));
  for (const k of ["dependencies","devDependencies"]) for (const n in p[k]??{})
    p[k][n]=(lock[dir+"/node_modules/"+n]??lock["node_modules/"+n]).version;
  fs.writeFileSync(f, JSON.stringify(p,null,1)+"\n"); }'
}

if [ ! -f package-lock.json ]; then
  step 01-install npm install
  step 02-pin pin_versions
  step 03-relock npm install
fi
rm -rf node_modules apps/web/node_modules apps/web/dist
step 04-ci npm ci
step 05-typecheck npm run typecheck
step 06-build npm run build
for t in tests/*.test.ts; do
  step "07-test-$(basename "$t" .test.ts)" node --experimental-sqlite --experimental-strip-types --test "$t"
done
step 08-playwright-install npx playwright install ${CI:+--with-deps} chromium
step 09-e2e npm run test:e2e
echo "ALL CHECKS PASSED" | tee -a reports/summary.txt
