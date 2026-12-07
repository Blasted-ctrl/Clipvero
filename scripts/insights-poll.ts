import { refreshAllChannels } from "../src/server/youtube";

// Usage: pnpm insights:poll [minutes]
// Refreshes every linked YouTube channel once, or every N minutes until
// stopped. Each refresh stores a view snapshot that the performance tracker
// learns from. A refresh costs about 5 of the default 10,000 daily API units
// per channel, so even every 30 minutes stays far inside the quota.
const minutes = process.argv[2] ? Number(process.argv[2]) : 0;
if (!Number.isFinite(minutes) || minutes < 0 || (minutes > 0 && minutes < 15))
  throw new Error("Choose 0 (once) or an interval of at least 15 minutes.");
async function once() {
  for (const result of await refreshAllChannels())
    console.log(new Date().toISOString(), JSON.stringify(result));
}
await once();
if (minutes) setInterval(() => void once(), minutes * 60_000);
