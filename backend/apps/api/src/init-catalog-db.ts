import { DatabaseService } from './database.service.js';
import { CloudCatalogService } from './cloud-catalog.service.js';
const db = new DatabaseService();
try {
  await new CloudCatalogService(db).initialize();
  console.log('Catalog tables initialized; no products or privileged users were created.');
} catch { console.error('Catalog initialization failed; check protected MySQL configuration.'); process.exitCode = 1; }
finally { await db.onModuleDestroy(); }
