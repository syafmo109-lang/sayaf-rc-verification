# Offline substitute for `vite build`, using the esbuild bundled with tsx
set -e
G=$(npm root -g); ES=${ESBUILD:-/opt/npm-tools/node_modules/@esbuild/linux-x64/bin/esbuild}
rm -rf apps/web/dist; cp -r apps/web/public apps/web/dist
sed 's#/src/main.tsx#/app.js#' apps/web/index.html > apps/web/dist/index.html
NODE_PATH="$G" "$ES" apps/web/src/main.tsx --bundle --format=esm --jsx=automatic --minify --define:process.env.NODE_ENV='"production"' --outfile=apps/web/dist/app.js
