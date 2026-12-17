/**
 * Registers the outbox-relay schedule on QStash (every 5 minutes).
 *
 * Vercel's Hobby plan only allows daily crons, so the every-5-minutes relay
 * cannot live in vercel.json. QStash is already part of the stack and its
 * Schedules feature covers this on the free tier.
 *
 * Usage:
 *   NEXT_PUBLIC_APP_URL=https://your-app.vercel.app CRON_SECRET=... \
 *   QSTASH_TOKEN=... bun run jobs:schedule
 *
 * Idempotent: an existing schedule targeting the relay path is replaced.
 * Pass --list to only print schedules, --delete to remove the relay schedule.
 */
import { Client } from '@upstash/qstash';

const RELAY_PATH = '/api/cron/relay-outbox';
const RELAY_CRON = '*/5 * * * *';

async function main() {
  const token = process.env.QSTASH_TOKEN;
  if (!token) {
    console.error('[qstash-schedule] QSTASH_TOKEN is required');
    process.exit(1);
  }

  const client = new Client({ token, baseUrl: process.env.QSTASH_URL });
  const args = process.argv.slice(2);

  const existing = (await client.schedules.list()).filter((s) =>
    s.destination.endsWith(RELAY_PATH)
  );

  if (args.includes('--list')) {
    for (const s of await client.schedules.list()) {
      console.log(`${s.scheduleId}\t${s.cron}\t${s.destination}`);
    }
    return;
  }

  if (args.includes('--delete')) {
    for (const s of existing) {
      await client.schedules.delete(s.scheduleId);
      console.log(`[qstash-schedule] deleted ${s.scheduleId} (${s.destination})`);
    }
    if (existing.length === 0) console.log('[qstash-schedule] no relay schedule found');
    return;
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  const cronSecret = process.env.CRON_SECRET;
  if (!appUrl || !cronSecret) {
    console.error('[qstash-schedule] NEXT_PUBLIC_APP_URL and CRON_SECRET are required');
    process.exit(1);
  }
  const destination = `${appUrl.replace(/\/$/, '')}${RELAY_PATH}`;

  for (const s of existing) {
    await client.schedules.delete(s.scheduleId);
    console.log(`[qstash-schedule] replaced existing schedule ${s.scheduleId}`);
  }

  const { scheduleId } = await client.schedules.create({
    destination,
    cron: RELAY_CRON,
    headers: { Authorization: `Bearer ${cronSecret}` },
  });

  console.log(`[qstash-schedule] created ${scheduleId}: ${RELAY_CRON} -> ${destination}`);
}

main().catch((error) => {
  console.error('[qstash-schedule] failed', error);
  process.exit(1);
});
