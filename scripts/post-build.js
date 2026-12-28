/**
 * Post-build fixer for GitHub Pages deployment.
 *
 * - Patches Expo Router loader paths for the repository subpath.
 * - Creates .nojekyll and the SPA 404 fallback.
 * - Writes version.json and embeds the same build id into index.html so
 *   open pages can detect a newer deployment without manual refreshing.
 */
const fs = require('fs');
const path = require('path');
const { icon, web, experiments } = require('../app.json').expo;

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const jsDir = path.join(dist, '_expo', 'static', 'js', 'web');
const BASE = experiments.baseUrl.replace(/\/$/, '');

if (!fs.existsSync(dist)) {
  console.error('Missing dist directory after Expo export.');
  process.exit(1);
}

// 1. Patch the hardcoded loader path in every JS bundle.
if (fs.existsSync(jsDir)) {
  const files = fs.readdirSync(jsDir).filter((file) => file.endsWith('.js'));
  for (const file of files) {
    const filePath = path.join(jsDir, file);
    let content = fs.readFileSync(filePath, 'utf8');
    const before = content.split('/_expo/loaders').length - 1;
    content = content.split('/_expo/loaders').join(`${BASE}/_expo/loaders`);
    fs.writeFileSync(filePath, content);
    if (before > 0) console.log(`Patched ${file}: ${before} loader path(s)`);
  }
}

// 2. Create .nojekyll.
const nojekyll = path.join(dist, '.nojekyll');
if (!fs.existsSync(nojekyll)) {
  fs.writeFileSync(nojekyll, '');
  console.log('Created .nojekyll');
}

// 3. Generate immutable build metadata and embed it into the HTML shell.
const builtAt = new Date().toISOString();
const commitSha = String(process.env.GITHUB_SHA || process.env.HK_TRANSIT_COMMIT_SHA || '').trim();
const buildId = String(
  process.env.HK_TRANSIT_BUILD_ID || commitSha || `local-${builtAt}`
).trim();
if (!buildId) {
  console.error('Unable to create a non-empty build identifier.');
  process.exit(1);
}

const version = { buildId, commitSha, builtAt };
const versionPath = path.join(dist, 'version.json');
fs.writeFileSync(versionPath, `${JSON.stringify(version, null, 2)}\n`);
const writtenVersion = JSON.parse(fs.readFileSync(versionPath, 'utf8'));
if (!writtenVersion.buildId) {
  console.error('version.json does not contain a build identifier.');
  process.exit(1);
}
console.log(`Created version.json (${buildId})`);

const indexHtml = path.join(dist, 'index.html');
const notFound = path.join(dist, '404.html');
if (!fs.existsSync(indexHtml)) {
  console.error('Missing dist/index.html after Expo export.');
  process.exit(1);
}

let html = fs.readFileSync(indexHtml, 'utf8');
// Expo's single-page export uses its own HTML shell instead of app/+html.tsx.
// Replace its viewport before writing both the homepage and the deep-link fallback.
const viewport = /<meta\b[^>]*\bname=["']viewport["'][^>]*>/gi;
if (html.match(viewport)?.length !== 1) {
  throw new Error('Expected exactly one viewport in the Expo web export.');
}
const fitHomeScreen = fs.readFileSync(path.join(__dirname, 'home-screen-fit.js'), 'utf8');
html = html.replace(viewport, () => `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <script>${fitHomeScreen}</script>`);
// Use the display name for new home-screen shortcuts while keeping the Pages path stable.
const appIcon = 'apple-touch-icon.png';
fs.copyFileSync(path.join(root, icon), path.join(dist, appIcon));
const manifest = {
  name: web.name,
  short_name: web.shortName,
  start_url: BASE + '/',
  scope: BASE + '/',
  display: web.display,
  theme_color: web.themeColor,
  background_color: web.backgroundColor,
  icons: [{ src: appIcon, sizes: '1024x1024', type: 'image/png' }],
};
fs.writeFileSync(path.join(dist, 'manifest.webmanifest'), JSON.stringify(manifest, null, 2));
const appName = web.shortName.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
html = html.replace('</head>', `
    <style id="hk-transit-viewport">
      /* Size the first paint before React Native Web mounts. Keep pinch zoom available. */
      html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
      html, body, #root { margin: 0; width: 100%; min-width: 0; box-sizing: border-box; }
      #root { height: 100dvh; }
    </style>
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-title" content="${appName}" />
    <meta name="application-name" content="${appName}" />
    <link rel="apple-touch-icon" href="${BASE}/${appIcon}" />
    <link rel="manifest" href="${BASE}/manifest.webmanifest" />
  </head>`);
const escapedBuildId = buildId
  .replaceAll('&', '&amp;')
  .replaceAll('"', '&quot;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;');
const buildMeta = `<meta name="hk-transit-build" content="${escapedBuildId}">`;
if (/<meta\s+name=["']hk-transit-build["'][^>]*>/i.test(html)) {
  html = html.replace(/<meta\s+name=["']hk-transit-build["'][^>]*>/i, buildMeta);
} else if (/<head[^>]*>/i.test(html)) {
  html = html.replace(/<head[^>]*>/i, (head) => `${head}\n    ${buildMeta}`);
} else {
  console.error('Unable to embed the build identifier because index.html has no head element.');
  process.exit(1);
}
// Show a lightweight first paint on slow connections until React mounts.
html = html.replace('<div id="root"></div>',
  '<div id="root"><div role="status" style="margin:auto;text-align:center;font:700 21px system-ui;color:#C41230">HK Transit<br><progress aria-label="Loading" style="width:110px;height:5px;accent-color:#C41230"></progress></div></div>');
html = html.replace('<script src="' + BASE + '/_expo/static/js/web/entry-',
  '<script fetchpriority="high" src="' + BASE + '/_expo/static/js/web/entry-');
// Old shortcuts and route links must follow future releases without pinning an old JS bundle.
if (process.env.GITHUB_REPOSITORY === 'rwang181-oss/HK-Transit-AI') {
  html = `<!doctype html><html lang="zh-HK"><head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <title>${appName}</title>
    ${buildMeta}
    <script>
      const target = new URL(location.href);
      target.pathname = '${BASE}/' + target.pathname.slice('/HK-Transit-AI/'.length);
      location.replace(target.href);
    </script>
  </head><body><a href="${BASE}/">${appName}</a></body></html>`;
}
fs.writeFileSync(indexHtml, html);

// 4. SPA fallback must contain the same build metadata.
fs.copyFileSync(indexHtml, notFound);
console.log('Created 404.html (SPA fallback)');
console.log('Post-build complete.');
