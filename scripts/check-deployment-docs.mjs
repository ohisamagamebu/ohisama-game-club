import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = relativePath => fs.readFileSync(path.join(root, relativePath), 'utf8');

const envExample = read('bot/.env.example');
const deployment = read('bot/docs/DEPLOYMENT.md');
const readiness = read('bot/docs/PRODUCTION_READINESS.md');
const rootReadme = read('README.md');
const botReadme = read('bot/README.md');
const gitignore = read('.gitignore');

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
  ['readiness checklist distinguishes CI from production validation', /CI成功はコード検査/.test(readiness)],
  ['gitignore excludes local environment secrets', /^\\.env\\*?$/m.test(gitignore) || /^\\.env\\.\\*$/m.test(gitignore)],
  ['gitignore excludes database dumps and encrypted backups', gitignore.includes('*.dump') && gitignore.includes('*.enc')]
];

for (const [name, passed] of checks) {
  if (!passed) throw new Error('Missing deployment documentation requirement: ' + name);
  console.log('OK', name);
}
console.log('OK all ' + variables.length + ' environment variables are documented in both release guides');
