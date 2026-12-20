// Admin page markup lives in _includes/admin/*.html (#109 工作包7);
// pages/admin/index.html only assembles them. Tests that assert on panel
// markup read the expanded page through this helper so assertions keep
// covering the rendered structure, not the assembly file.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

function readAdminHtml() {
  let page = fs.readFileSync(path.join(root, 'pages/admin/index.html'), 'utf8');
  page = page.replace(/\{% include (admin\/[\w-]+\.html) %\}/g, (match, file) =>
    fs.readFileSync(path.join(root, '_includes', file), 'utf8'));
  return page;
}

module.exports = { readAdminHtml };
