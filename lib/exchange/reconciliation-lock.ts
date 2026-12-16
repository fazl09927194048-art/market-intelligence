type LockClient = {
 query: (sql:string, values?:any[]) => Promise<{rows:any[]}>;
 release: (err?:Error|boolean) => void;
};

export class ReconciliationLockUnavailableError extends Error {
 constructor(){
  super('Reconciliation is already running for this exchange. Retry shortly.');
  this.name='ReconciliationLockUnavailableError';
 }
}

/** Session-scoped PostgreSQL advisory lock held on a dedicated pooled session while callback work uses the application's database pool. */
export async function withSessionAdvisoryLock<T>(
 connect:()=>Promise<LockClient>,
 userId:string,
 lockNamespace:string,
 work:()=>Promise<T>,
):Promise<T>{
 const client=await connect();
 let acquired=false;
 let destroyClient=false;
 try{
  const result=await client.query(
   'SELECT pg_try_advisory_lock(hashtext($1),hashtext($2)) AS locked',
   [userId,lockNamespace],
  );
  acquired=Boolean(result.rows[0]?.locked);
  if(!acquired) throw new ReconciliationLockUnavailableError();
  return await work();
 }finally{
  if(acquired){
   try{
    const unlocked=await client.query('SELECT pg_advisory_unlock(hashtext($1),hashtext($2)) AS unlocked',[userId,lockNamespace]);
    if(unlocked.rows[0]?.unlocked!==true) destroyClient=true;
   }catch{
    destroyClient=true;
   }
  }
  client.release(destroyClient);
 }
}
