import { DatabaseService } from './database.service.js';
import { cloudBusSchema } from './cloud-bus-storage.js';
const db=new DatabaseService();
try {if(db.dialect!=='mysql')throw Error('MySQL required');for(const sql of cloudBusSchema)await db.query(sql);console.log('Cloud bus tables initialized; no bookings or identities created.');}
catch {console.error('Cloud bus schema initialization failed; check protected database configuration.');process.exitCode=1;}
finally {await db.onModuleDestroy();}
