/** 描画を受け持つ別プロセス */
import { runJob } from './render-job.ts';
import type { Job } from './render.ts';

process.on('message', async (job: Job) => {
  try {
    process.send!(await runJob(job));
  } catch (e) {
    process.send!({ error: e instanceof Error ? e.message : String(e) });
  }
});
process.on('disconnect', () => process.exit());
