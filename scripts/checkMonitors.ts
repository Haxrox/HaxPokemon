import { createMonitors } from '../src/monitors/factory.js';

function emitWarning(title: string, message: string): void {
  const sanitized = message.replace(/\r?\n/g, ' ');
  console.log(`::warning title=${title}::${sanitized}`);
}

async function main(): Promise<void> {
  const monitors = createMonitors();
  console.log(`Checking ${monitors.length} configured store monitors...`);

  let warnings = 0;

  for (const monitor of monitors) {
    const { id, name, baseUrl } = monitor.storeConfig;
    try {
      const items = await monitor.poll();
      const health = monitor.getHealth();

      if (health.status === 'ERROR') {
        warnings++;
        emitWarning(
          `Monitor Check Failed (${id})`,
          `${name} (${baseUrl}) failed: ${health.lastErrorMessage || 'Unknown error'}`
        );
      } else if (items.length === 0) {
        warnings++;
        emitWarning(
          `Monitor Returned No Items (${id})`,
          `${name} (${baseUrl}) is ONLINE but returned 0 products.`
        );
      } else {
        console.log(`✅ ${name} (${id}): ${items.length} products (${health.itemsInStock} in stock)`);
      }
    } catch (err: any) {
      warnings++;
      emitWarning(
        `Monitor Check Exception (${id})`,
        `${name} (${baseUrl}) threw an error: ${err?.message || String(err)}`
      );
    }
  }

  console.log(`Monitor check complete: ${monitors.length - warnings}/${monitors.length} healthy, ${warnings} warning(s).`);
}

main().catch((err) => {
  emitWarning('Monitor Check Runner Error', err?.message || String(err));
});
