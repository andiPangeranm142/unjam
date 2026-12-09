// Daily watch (scheduledTrigger, runs as the APP).
//
// Thin wrapper: the whole watch lives in src/lib/watch.js, shared with
// the admin page's "Run watch now" button, so the scheduled run and the
// manual run execute the same code. NEVER throws out of run(): runWatch
// counts its own failures, and a failure to even start it is reported
// as a zero-checked summary with errors: 1.
import { kvs } from '@forge/kvs';
import { asAppJira } from './lib/forge-clients.js';
import { runWatch } from './lib/watch.js';

export async function run(event) {
  try {
    return await runWatch({
      jira: asAppJira(),
      storage: kvs,
      now: new Date(),
      triggeredBy: 'schedule',
    });
  } catch {
    console.log(
      JSON.stringify({
        event: 'unjam-daily-watch',
        checked: 0,
        cleared: 0,
        escalated: 0,
        errors: 1,
        at: new Date().toISOString(),
      }),
    );
    return { checked: 0, cleared: 0, escalated: 0, errors: 1 };
  }
}
