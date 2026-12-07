import { DatabaseService } from './database.service.js';
import { CloudTravellersService } from './cloud-travellers.service.js';
const db = new DatabaseService();
try { await new CloudTravellersService(db).initialize(); console.log('Traveller tables initialized; no personal records or identities created.'); }
catch { console.error('Traveller initialization failed; check protected MySQL configuration.'); process.exitCode = 1; }
finally { await db.onModuleDestroy(); }
