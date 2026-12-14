// Builds the single-file apps that run by double-clicking them:
//   dist/easyledmap.html     the 2D mapper (index.html)
//   dist/easyledmap-3d.html  3D capture (capture3d.html)
// Run: node tools/build.js
const fs = require('fs'), path = require('path'), root = path.join(__dirname, '..');
const icon = Buffer.from(fs.readFileSync(path.join(root, 'icon.svg'))).toString('base64');
const PAGES = [['index.html', 'easyledmap.html'], ['capture3d.html', 'easyledmap-3d.html']];
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
for (const [src, out] of PAGES) {
  let html = fs.readFileSync(path.join(root, src), 'utf8');
  html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, f) => `<style>\n${fs.readFileSync(path.join(root, f), 'utf8')}</style>`);
  html = html.replace(/<script src="([^"]+)"><\/script>/g, (_, f) => `<script>\n${fs.readFileSync(path.join(root, f), 'utf8').replace(/<\/script/g, '<\\/script')}</script>`);
  html = html.replace(/<link rel="manifest"[^>]*>\n?/, '');
  html = html.replace(/<link rel="icon"[^>]*>/, `<link rel="icon" href="data:image/svg+xml;base64,${icon}">`);
  // Links between the two pages point at the other built file.
  for (const [s2, o2] of PAGES) html = html.split(`href="${s2}"`).join(`href="${o2}"`);
  fs.writeFileSync(path.join(root, 'dist', out), html);
  console.log(`dist/${out}  ${(html.length / 1024).toFixed(0)} KB`);
}
