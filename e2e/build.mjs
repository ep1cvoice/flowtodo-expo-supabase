// Builds the web app into `dist-e2e/`, pointed at the local Supabase stack.
import { execFileSync, execSync } from 'node:child_process';

const { API_URL, ANON_KEY } = JSON.parse(execSync('supabase status -o json', { encoding: 'utf8' }));

// `.env` points at the hosted project. The tests create accounts and tasks, so they must never
// run against it.
if (!['127.0.0.1', 'localhost'].includes(new URL(API_URL).hostname)) {
  throw new Error(`Refusing to build E2E tests against a non-local Supabase: ${API_URL}`);
}

// --clear: Metro may otherwise reuse modules cached with the keys from `.env`.
execFileSync(
  process.execPath,
  ['node_modules/expo/bin/cli', 'export', '-p', 'web', '--output-dir', 'dist-e2e', '--clear'],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      EXPO_PUBLIC_SUPABASE_URL: API_URL,
      EXPO_PUBLIC_SUPABASE_ANON_KEY: ANON_KEY,
    },
  }
);
