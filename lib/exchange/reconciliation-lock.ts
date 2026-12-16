type LockClient = {query:(sql:string,values?:any[])=>Promise<{rows:any[]}>;release:(err?:Error|boolean)=>void};

export class ReconciliationLockUnavailableError extends Error {
 constructor(){super('Reconciliation is already running for this exchange. Retry shortly.');this.name='ReconciliationLockUnavailableError';}
}

/** Session advisory lock runner with safe connection disposal on unlock failure. */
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
  const result=await client.query('SELECT pg_try_advisory_lock(hashtext($1),hashtext($2)) AS locked',[userId,lockNamespace]);
  acquired=result.rows[0]?.locked===true;
  if(!acquired)throw new ReconciliationLockUnavailableError();
  return await work();
 }finally{
  if(acquired){
   try{
    const result=await client.query('SELECT pg_advisory_unlock(hashtext($1),hashtext($2)) AS unlocked',[userId,lockNamespace]);
    // Never return a connection to the pool unless PostgreSQL confirms the
    // session lock was actually released. A false result means our session's
    // lock state is not what this runner expects, so discard the connection.
    if(result.rows[0]?.unlocked!==true)destroyClient=true;
   }catch{destroyClient=true;}
  }
  client.release(destroyClient);
 }
}
