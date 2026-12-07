import {DatabaseService} from './database.service.js';
import {subscriptionSchema} from './subscription-storage.js';
const db=new DatabaseService();
try{if(db.dialect!=='mysql')throw Error();for(const sql of subscriptionSchema)await db.query(sql);console.log('Subscription tables initialized; no consents, recipients or messages created.');}
catch{console.error('Subscription schema initialization failed; inspect protected database configuration.');process.exitCode=1;}
finally{await db.onModuleDestroy();}
