import fs from 'node:fs';

const html = fs.readFileSync('blog/index.html', 'utf8');
const js = fs.readFileSync('assets/js/site.js', 'utf8');

const checks = [
  ['blog archive load-more button', html.includes('id="blog-load-more"')],
  ['blog archive load-more click handler', js.includes("getElementById('blog-load-more')")],
  ['blog archive page increment', js.includes('blogArchivePage+=1')]
];

for (const [name, passed] of checks) {
  if (!passed) throw new Error(`Missing required hook: ${name}`);
  console.log('OK', name);
}
