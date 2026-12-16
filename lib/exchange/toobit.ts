import crypto from 'node:crypto';
import type {ExchangeAdapter,ExchangeCredentials,ExchangePermissions} from './types';

const BASE='https://api.toobit.com';
const RECV_WINDOW=5000;
type Params=Record<string,string|number|boolean|undefined>;

function encode(params:Params){
 return Object.entries(params).filter(([,v])=>v!==undefined).map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(String(v))).join('&');
}
export function toobitSignature(secret:string,query:string){
 return crypto.createHmac('sha256',secret).update(query).digest('hex');
}
function assertSupported(c:ExchangeCredentials){
 if(c.environment!=='LIVE')throw new Error('Toobit does not provide a dedicated external API testnet; use LIVE credentials only for read-only connectivity.');
 if(c.accountType!=='FUTURES')throw new Error('The initial Toobit adapter supports USDT-M Futures only.');
}
async function request(c:ExchangeCredentials,path:string,params:Params={},signed=false){
 assertSupported(c);
 const p:Params={...params};
 if(signed){p.timestamp=Date.now();p.recvWindow=RECV_WINDOW;}
 const query=encode(p);
 const signature=signed?toobitSignature(c.apiSecret,query):undefined;
 const url=BASE+path+(query?'?'+query:'')+(signature?'&signature='+signature:'');
 let response:Response;
 try{
  response=await fetch(url,{method:'GET',headers:{'X-BB-APIKEY':c.apiKey},cache:'no-store',signal:AbortSignal.timeout(10000)});
 }catch(error){
  throw new Error('TOOBIT_TRANSPORT_UNKNOWN: '+(error instanceof Error?error.message:'Network failure'));
 }
 const raw=await response.text();
 let payload:any;
 try{payload=JSON.parse(raw);}catch{payload={raw};}
 if(!response.ok||payload?.code!==undefined&&Number(payload.code)!==200){
  const code=payload?.code??response.status;
  const message=String(payload?.msg||payload?.message||response.statusText||'Request failed');
  if(response.status>=500)throw new Error('TOOBIT_OUTCOME_UNKNOWN: '+code+' '+message);
  throw new Error('TOOBIT_'+code+': '+message);
 }
 return payload?.data??payload;
}
const adapter:ExchangeAdapter={
 name:'toobit',
 async connect(c){const result=await this.testConnection(c);if(!result.ok)throw new Error(result.message);},
 async testConnection(c){
  try{
   assertSupported(c);
   await request(c,'/api/v1/futures/balance',{category:'USDT'},true);
   const permissions:ExchangePermissions={marketData:true,accountRead:true,trading:false,withdrawals:false,raw:{adapterMode:'READ_ONLY',category:'USDT',liveTradingEnabled:false}};
   return{ok:true,message:'Connected to Toobit USDT-M Futures in read-only mode. Live order placement is disabled.',permissions};
  }catch(error){return{ok:false,message:error instanceof Error?error.message:'Toobit connection failed'};}
 },
 async getAccount(c){
  const [balances,positions]=await Promise.all([
   request(c,'/api/v1/futures/balance',{category:'USDT'},true),
   request(c,'/api/v1/futures/positions',{category:'USDT'},true)
  ]);
  const leverage=Array.isArray(positions)?positions.map((position:any)=>({symbol:position.symbol,leverage:position.leverage,marginType:position.marginType})): [];
  return{exchange:'toobit',accountType:'FUTURES',category:'USDT',balances,positions,leverage,mode:'READ_ONLY'};
 },
 async getBalance(c){return request(c,'/api/v1/futures/balance',{category:'USDT'},true);},
 async getMarkets(c){return request(c,'/api/v1/exchangeInfo');},
 async getTicker(c,s){const rows=await request(c,'/quote/v1/contract/ticker/24hr',{symbol:s.toUpperCase()});return Array.isArray(rows)?rows[0]??null:rows;},
 async getOrderBook(c,s,l=100){return request(c,'/quote/v1/depth',{symbol:s.toUpperCase(),limit:Math.min(1000,Math.max(5,Math.trunc(l)))});},
 async getOpenOrders(c,s){return request(c,'/api/v2/futures/open-orders',{symbol:s?.toUpperCase(),category:'USDT',limit:1000},true);},
 async getOrderHistory(c,s,l=50){return request(c,'/api/v2/futures/history-orders',{symbol:s.toUpperCase(),category:'USDT',limit:Math.min(1000,Math.max(1,Math.trunc(l)))},true);},
 async getPositions(c){return request(c,'/api/v1/futures/positions',{category:'USDT'},true);},
 async createOrder(){throw new Error('TOOBIT_LIVE_TRADING_DISABLED: Toobit has no external API testnet. Order submission remains locked until dedicated simulation, reconciliation and explicit live enablement are completed.');},
 async cancelOrder(){throw new Error('TOOBIT_LIVE_TRADING_DISABLED: Order mutations are locked in the initial read-only adapter.');},
 async getOrderStatus(c,s,o,cid){
  if(Boolean(o)===Boolean(cid))throw new Error('Provide exactly one of orderId or clientOrderId.');
  return request(c,'/api/v2/futures/order',{orderId:o,origClientOrderId:cid,category:'USDT'},true);
 }
};
export default adapter;
