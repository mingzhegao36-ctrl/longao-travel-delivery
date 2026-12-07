import { DatabaseService } from './database.service.js';
let db: DatabaseService | undefined;
try {
  db = new DatabaseService(); await db.initialize();
  console.log('Auth schema initialized. No privileged accounts were created.');
} catch { console.error('Auth schema initialization failed. Check protected database configuration and permissions.'); process.exitCode = 1; }
finally { await db?.onModuleDestroy(); }
