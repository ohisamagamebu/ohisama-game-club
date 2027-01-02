import fs from 'node:fs';
import path from 'node:path';

const html = fs.readFileSync('blog/index.html', 'utf8');
const js = fs.readFileSync('assets/js/site.js', 'utf8');
const memberProfile = fs.readFileSync('member/profile/index.html', 'utf8');
const newsPage = fs.readFileSync('news/index.html', 'utf8');
const news = JSON.parse(fs.readFileSync('data/news.json', 'utf8'));
const members = JSON.parse(fs.readFileSync('data/members.json', 'utf8'));

const checks = [
  ['blog archive load-more button', html.includes('id="blog-load-more"')],
  ['blog archive load-more click handler', js.includes("getElementById('blog-load-more')")],
  ['blog archive page increment', js.includes('blogArchivePage+=1')],
  ['blog search input', html.includes('id="blog-search"')],
  ['blog search event handler', js.includes("blogSearchInput?.addEventListener('input'")],
  ['blog search filtering', js.includes('blogSearchQuery.toLocaleLowerCase')],
  ['blog API pagination state', js.includes('blogApiHasMore = items.length === 50')],
  ['blog API offset loading', js.includes("'/api/blogs?limit=50&offset='+blogs.length")],
  ['blog archive load-more async handler', js.includes("addEventListener('click',async()=>")],
  ['anonymous blog view tracking', js.includes("'/api/blogs/'+encodeURIComponent(identifier)+'/view")],
  ['session-scoped visitor token', js.includes("sessionStorage.getItem('ohisama-blog-view-session')")],
  ['member directory API integration', js.includes("fetch(blogApiBase+'/api/members'")],
  ['dynamic member profile page', memberProfile.includes('data-page="member-profile"') && memberProfile.includes('site.js?v=')],
  ['dynamic member profile links', js.includes("member/profile/?id=")],
  ['external dynamic URLs are restricted to HTTPS', js.includes("parsed.protocol === 'https:' && !parsed.username && !parsed.password")],
  ['member social links use HTTPS URL validation', js.includes('externalHttpsUrl(m.x)') && js.includes('externalHttpsUrl(m.youtube)')],
  ['sponsor links use HTTPS URL validation', js.includes('externalHttpsUrl(p.url)')],
  ['member blog author normalization strips whitespace', js.includes("replace(/\\s/g")],
  ['member blog author normalization removes numeric zero padding', js.includes("replace(/0+(\\d+)/g")],
  ['invalid news article IDs do not fall back to the first article', js.includes('const n = id ? news.find(x=>x.id===id) : null;')],
  ['news page exposes every supported category filter', ['event', 'info', 'report'].every(category => newsPage.includes(`data-filter="${category}"`))],
  ['news page category filters exclude unsupported values', [...newsPage.matchAll(/data-filter="([^"]+)"/g)].map(match => match[1]).filter(value => value !== 'all').every(value => ['event', 'info', 'report'].includes(value))]
];

function collectHtmlFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return collectHtmlFiles(fullPath);
    return entry.isFile() && entry.name.endsWith('.html') ? [fullPath] : [];
  });
}

function hasUniqueIds(items) {
  const ids = items.map(item => item.id);
  return ids.every((id, index) => typeof id === 'string' && id.length > 0 && ids.indexOf(id) === index);
}

checks.push(
  ['news data has unique, non-empty IDs', hasUniqueIds(news)],
  ['member data has unique, non-empty IDs', hasUniqueIds(members)],
  ['news entries have required fields and body paragraphs', news.length > 0 && news.every(item =>
    ['date', 'category', 'categoryKey', 'title', 'summary'].every(key => typeof item[key] === 'string' && item[key].trim()) &&
    Array.isArray(item.body) && item.body.length > 0 && item.body.every(paragraph => typeof paragraph === 'string' && paragraph.trim())
  )],
  ['news category keys use supported values', news.every(item => ['info', 'event', 'report'].includes(item.categoryKey))],
  ['member entries have required profile fields', members.length > 0 && members.every(item =>
    ['name', 'nickname', 'games', 'bio'].every(key => typeof item[key] === 'string' && item[key].trim())
  )]
);

const htmlFiles = collectHtmlFiles('.');
checks.push(
  ['all HTML pages use the current shared JavaScript cache key', htmlFiles.length > 0 && htmlFiles.every(file =>
    fs.readFileSync(file, 'utf8').includes('assets/js/site.js?v=20261230-1')
  )],
  ['all HTML pages use the current shared CSS cache key', htmlFiles.length > 0 && htmlFiles.every(file =>
    fs.readFileSync(file, 'utf8').includes('assets/css/style.css?v=20261228-17')
  )]
);

for (const [name, passed] of checks) {
  if (!passed) throw new Error(`Missing required check: ${name}`);
  console.log('OK', name);
}
console.log(`Checked ${htmlFiles.length} HTML pages, ${news.length} news entries, and ${members.length} member profiles.`);
