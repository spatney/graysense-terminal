import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Shared by the workflow planner and Firebase's predeploy hooks. Google also
// enforces the repository, workflow, ref, event and environment through OIDC.
const env = process.env;
const workflow = `${env.GITHUB_REPOSITORY}/.github/workflows/firebase.yml@refs/heads/main`;
if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_WORKFLOW_REF !== workflow) {
  throw new Error('Publish from GitHub Actions > CI and Firebase > Run workflow on main, not from a local checkout.');
}

const deployInputs = ['firebase.json', '.firebaserc', 'scripts/firebase-deploy.mjs', '.github/workflows/firebase.yml'];
const webInputs = [
  'src/', ':(exclude,glob)src/**/*.test.*', 'remote/', 'public/', 'CHANGELOG.md',
  'package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.ts',
  '.github/workflows/ci.yml', ...deployInputs,
];

function git(...args) {
  const { status, error } = spawnSync('git', args, { stdio: ['ignore', 'ignore', 'inherit'] });
  if (error) throw error;
  if (status !== 0 && status !== 1) throw new Error(`git ${args[0]} failed (status ${status}).`);
  return status === 0;
}

function changed(from, to, paths) {
  return !git('diff', '--quiet', '--no-renames', from, to, '--', ...paths);
}

function targetForRun() {
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  if (env.GITHUB_EVENT_NAME === 'push') {
    // A new branch or a history rewrite may leave no comparison commit.
    if (!event.before || !git('rev-parse', '--verify', '--quiet', `${event.before}^{commit}`)) return 'hosting';
    return changed(event.before, env.GITHUB_SHA, webInputs) ? 'hosting' : '';
  }
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch') {
    if (event.inputs.target === 'hosting') return 'hosting';
    if (['database', 'database-check'].includes(event.inputs.target)) return 'database';
  }
  throw new Error('Unsupported Firebase deployment request.');
}

const target = targetForRun();
const command = process.argv[2];
if (command === 'plan') {
  appendFileSync(env.GITHUB_OUTPUT, `target=${target}\n`);
  console.log(target ? `Selected Firebase ${target}.` : 'No web changes. Running CI only.');
} else {
  const project = JSON.parse(readFileSync('.firebaserc', 'utf8')).projects.default;
  if (!target || command !== target || env.GCLOUD_PROJECT !== project || !env.GOOGLE_GHA_CREDS_PATH) {
    throw new Error('Expected the selected Firebase target, default project and GitHub OIDC credentials.');
  }
  if (target === 'hosting' && (resolve(env.RESOURCE_DIR) !== resolve('remote/dist') || !existsSync('remote/dist/index.html'))) {
    throw new Error('Only the browser build in remote/dist can be published.');
  }
  // A late CI job or a re-run must not roll back a newer change to that target.
  const inputs = target === 'hosting' ? webInputs : ['database.rules.json', ...deployInputs];
  if (changed(env.GITHUB_SHA, 'origin/main', inputs)) {
    throw new Error('The deployment inputs have changed. Run the workflow from the latest main.');
  }
}
