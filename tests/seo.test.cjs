const test=require('node:test'); const assert=require('node:assert'); const fs=require('node:fs');
const read=f=>fs.readFileSync(f,'utf8');
test('seo include decoupled with twitter/og/escape/structured data',()=>{
 const s=read('_includes/seo.html');
 for(const x of ['twitter:card','og:site_name','og:locale','zh_TW','escape','page.image','page.canonical_url','LocalBusiness','page.event']) assert.ok(s.includes(x),x);
 assert.ok(read('_layouts/default.html').includes('{% include seo.html %}'));
 assert.ok(read('_layouts/admin.html').includes('{% include seo.html %}'));
});
test('sitemap auto excludes private, robots disallows',()=>{
 const s=read('sitemap.xml'); assert.ok(s.includes('site.pages')&&s.includes('entry.noindex')&&s.includes('/admin/')&&s.includes('/checkin/'));
 const r=read('robots.txt'); assert.ok(r.includes('Disallow: /checkin/')&&r.includes('Disallow: /admin/'));
 for(const f of ['pages/checkin/index.html','pages/volunteer/index.html','404.html','offline.html']) assert.ok(read(f).includes('noindex: true'),f);
 assert.ok(read('pages/hiva/index.html').includes('description:'));
});
test('seo-meta pure helpers',()=>{
 global.document={title:'最新消息 | 風城部屋',querySelector:()=>null};
 global.location={href:'https://gisneyland.github.io/news/'};
 delete require.cache[require.resolve('../assets/js/seo-meta.js')];
 require('../assets/js/seo-meta.js');
 assert.equal(globalThis.SeoMeta.truncate('a  b',10),'a b');
 assert.equal(globalThis.SeoMeta.safeImage('javascript:alert(1)'),'');
 assert.ok(globalThis.SeoMeta.safeImage('/x.png').startsWith('https://'));
 assert.ok(read('assets/js/content.js').includes('SeoMeta.update'));
});
