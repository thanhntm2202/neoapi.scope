import { rebuildLiveValidationResults } from './liveResultsBuilder.ts';

async function main() {
  const res = await rebuildLiveValidationResults({ quiet: false });
  console.log('[live-gen] COMPLETE! Summary metrics:');
  console.log(JSON.stringify(res, null, 2));
}

main().catch((err) => {
  console.error('[live-gen] FATAL:', err);
  process.exit(1);
});
