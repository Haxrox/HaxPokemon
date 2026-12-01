import './polyfill.js';
import 'dotenv/config';
import { createDiscordClient } from './client.js';
import { BaseStoreMonitor } from './monitors/base.js';
import { createMonitors } from './monitors/factory.js';
import { StockDatabase } from './services/db.js';
import { StockManager } from './services/stockManager.js';

console.log('----------------------------------------------------');
console.log('🚀 Starting Vancouver Pokémon TCG Stock Tracking Bot');
console.log('----------------------------------------------------');

// 1. Initialize SQLite Database
const db = new StockDatabase();
const stockManager = new StockManager(db);

// 2. Initialize Store Monitors
const monitors: BaseStoreMonitor[] = createMonitors();

console.log(`[Init] Loaded ${monitors.length} store monitors for Canada & Metro Vancouver.`);

// 3. Initialize Discord Client & Notifier
const { client, notifier } = createDiscordClient(db, stockManager, monitors);

// Connect Notifier to StockManager events
stockManager.addListener(async (event) => {
  await notifier.handleStockEvent(event);
});

// 4. Polling Scheduler Engine with Jitter
const timers = new Set<ReturnType<typeof setTimeout>>();
let isShuttingDown = false;

function scheduleNextPoll(monitor: BaseStoreMonitor, delayMs: number) {
  if (isShuttingDown) return;

  const timer = setTimeout(async () => {
    timers.delete(timer);
    if (isShuttingDown) return;

    await runMonitorPoll(monitor);

    // Add ±15% jitter so requests don't fire on a rigid bot-like cadence
    const baseMs = monitor.storeConfig.pollIntervalSeconds * 1000;
    const jitterFactor = 0.85 + Math.random() * 0.30;
    scheduleNextPoll(monitor, Math.round(baseMs * jitterFactor));
  }, delayMs);

  timers.add(timer);
}

function startPollingEngine() {
  console.log('[Scheduler] Starting stock polling loop...');

  for (const monitor of monitors) {
    // Initial run with staggered delay (1s - 15s) to avoid burst traffic at startup
    const initialDelayMs = Math.floor(Math.random() * 14000) + 1000;
    scheduleNextPoll(monitor, initialDelayMs);
  }
}

async function runMonitorPoll(monitor: BaseStoreMonitor) {
  if (monitor.shouldSkipDueToBackoff()) {
    return;
  }
  try {
    const products = await monitor.poll();
    if (products.length > 0) {
      await stockManager.processProductUpdates(products);
    }
  } catch (err: any) {
    monitor.logErrorOnce(err.message || String(err));
  }
}

// 5. Connect Bot to Discord
const token = process.env.DISCORD_BOT_TOKEN;

if (token && token !== 'your_bot_token_here') {
  client.login(token)
    .then(() => {
      startPollingEngine();
    })
    .catch((err: any) => {
      console.error('[DiscordBot] Login failed:', err);
      console.log('[Scheduler] Running polling loop in standalone monitor mode without Discord connection.');
      startPollingEngine();
    });
} else {
  console.warn('⚠️ No DISCORD_BOT_TOKEN provided in .env! Running in monitor/simulation mode.');
  console.warn('➡️ Fill in DISCORD_BOT_TOKEN and DISCORD_CLIENT_ID in .env to connect to your Discord server.');
  startPollingEngine();
}

// 6. Graceful Shutdown
function handleShutdown() {
  console.log('\n[Shutdown] Stopping polling loops and closing database...');
  isShuttingDown = true;
  for (const t of timers) clearTimeout(t);
  timers.clear();
  client.destroy();
  db.close();
  console.log('[Shutdown] Bot safely shut down.');
  process.exit(0);
}

process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);
