// The Edge Function runs on Deno and cannot import the app's strings, so it keeps a copy.
// Node built-ins via require: this project has no @types/node.
/* eslint-disable @typescript-eslint/no-require-imports */
import { strings } from '@/shared/lib/strings';

const fs = require('fs');
const path = require('path');
declare const __dirname: string;

it('pushes the same texts the app shows', () => {
  const source: string = fs.readFileSync(
    path.join(__dirname, '../../../supabase/functions/send-push/handler.ts'),
    'utf8'
  );
  expect(source).toContain(`PUSH_TITLE = '${strings.pomodoro.notificationTitle}'`);
  expect(source).toContain(`PUSH_BODY = '${strings.pomodoro.notificationBody}'`);
});
