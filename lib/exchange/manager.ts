import type {ExchangeAdapter,ExchangeCredentials} from './types';
import binance from './binance';
import toobit from './toobit';

const adapters:Record<string,ExchangeAdapter>={binance,toobit};
export function getExchangeAdapter(name:string){const a=adapters[String(name||'').toLowerCase()];if(!a)throw new Error('Unsupported exchange: '+name);return a}
export class ExchangeManager{
 async test(n:string,c:ExchangeCredentials){return getExchangeAdapter(n).testConnection(c)}
 async account(n:string,c:ExchangeCredentials){return getExchangeAdapter(n).getAccount(c)}
 async balance(n:string,c:ExchangeCredentials){return getExchangeAdapter(n).getBalance(c)}
 async markets(n:string,c:ExchangeCredentials){return getExchangeAdapter(n).getMarkets(c)}
 async ticker(n:string,c:ExchangeCredentials,s:string){return getExchangeAdapter(n).getTicker(c,s)}
 async orderBook(n:string,c:ExchangeCredentials,s:string,l?:number){return getExchangeAdapter(n).getOrderBook(c,s,l)}
 async openOrders(n:string,c:ExchangeCredentials,s?:string){return getExchangeAdapter(n).getOpenOrders(c,s)}
 async history(n:string,c:ExchangeCredentials,s:string,l?:number){return getExchangeAdapter(n).getOrderHistory(c,s,l)}
 async positions(n:string,c:ExchangeCredentials){return getExchangeAdapter(n).getPositions(c)}
 async protectionOrders(n:string,c:ExchangeCredentials,s?:string){const adapter=getExchangeAdapter(n);if(!adapter.getProtectionOrders)return {orders:[],complete:false,blockers:['Native protection discovery is not supported by this exchange adapter.']};return adapter.getProtectionOrders(c,s)}
 async positionMode(n:string,c:ExchangeCredentials){return getExchangeAdapter(n).getPositionMode(c)}
 async createOrder(n:string,c:ExchangeCredentials,p:Record<string,unknown>){return getExchangeAdapter(n).createOrder(c,p)}
 async cancel(n:string,c:ExchangeCredentials,s:string,o?:string,cid?:string){return getExchangeAdapter(n).cancelOrder(c,s,o,cid)}
 async status(n:string,c:ExchangeCredentials,s:string,o?:string,cid?:string){return getExchangeAdapter(n).getOrderStatus(c,s,o,cid)}
 async fills(n:string,c:ExchangeCredentials,s:string,o:string){return getExchangeAdapter(n).getOrderTrades(c,s,o)}
}
export const exchangeManager=new ExchangeManager();
