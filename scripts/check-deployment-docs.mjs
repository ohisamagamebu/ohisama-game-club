import fs from 'node:fs';

const envExample = fs.readFileSync('bot/.env.example', 'utf8');
const deployment = fs.readFileSync('bot/docs/DEPLOYMENT.md', 'utf8');
const readiness = fs.readFileSync('bot/docs/PRODUCTION_READINESS.md', 'utf8');
const rootReadme = fs.readFileSync('README.md', 'utf8');
const botReadme = fs.readFileSync('bot/README.md', 'utf8');

const variables = [...envExample.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(match => match[1]);
const missing = variables.filter(name => !deployment.includes(name) || !readiness.includes(name));
if (missing.length) {
  throw new Error('Deployment documentation is missing environment variables: ' + missing.join(', '));
}

const checks = [
  ['root README links deployment guide', rootReadme.includes('bot/docs/DEPLOYMENT.md')],
  ['root README links production readiness checklist', rootReadme.includes('bot/docs/PRODUCTION_READINESS.md')],
  ['Bot README links deployment guide', botReadme.includes('docs/DEPLOYMENT.md')],
  ['Bot README links production readiness checklist', botReadme.includes('docs/PRODUCTION_READINESS.md')],
  ['deployment guide warns against committing secrets', /秘密情報をGitへコミットしない/.test(deployment)],
  ['readiness checklist distinguishes CI from production validation', /CI成功はコード検査/.test(readiness)]
];

for (const [name, passed] of checks) {
  if (!passed) throw new Error('Missing deployment documentation requirement: ' + name);
  console.log('OK', name);
}
console.log('OK all ' + variables.length + ' environment variables are documented in both release guides');
