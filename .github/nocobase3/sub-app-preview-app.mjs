import { appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Existing deployments keep their identity across the repository rename.
export function selectPreviewApp(number, lookup) {
  if (!/^[1-9]\d*$/u.test(String(number))) throw new Error('Invalid PR number.');
  const legacy = `multi-tenant-sub-app-pr-${number}`;
  const result = lookup(legacy);
  if (result.ok === true) return legacy;
  if (result.error?.code === 'NOT_FOUND' || result.error?.details?.httpStatus === 404)
    return `finder-smart-lab-pr-${number}`;
  throw new Error('Cannot determine the existing Preview app; refusing to create a duplicate.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const id = selectPreviewApp(process.env.PR_NUMBER, (app) => {
    const result = spawnSync('nb-studio', ['app', 'get', app, '--json'], { encoding: 'utf8' });
    if (result.error) throw result.error;
    return JSON.parse(result.stdout);
  });
  appendFileSync(process.env.GITHUB_ENV, `APP_ID=${id}\n`);
  console.log(`Preview app: ${id}`);
}
