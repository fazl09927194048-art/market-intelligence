export type TradingRiskValues = {
  max_order_usd:number; max_position_usd:number; max_daily_loss_usd:number;
  max_trades:number; max_leverage:number; allowed_symbols:string[];
  allowed_exchanges:string[]; execution_mode:'PAPER'|'CONFIRM'|'AUTONOMOUS';
  autonomous_enabled:boolean; emergency_stop:boolean;
};

/** Strictly validate API patches; notably, the string "false" must never become boolean true. */
export function normalizeTradingRiskPatch(patch:Record<string,unknown>,current:Record<string,any>):TradingRiskValues {
  const rawMode=patch.execution_mode??current.execution_mode??'PAPER';
  if(typeof rawMode!=='string'||!['PAPER','CONFIRM','AUTONOMOUS'].includes(rawMode.toUpperCase())) throw new Error('Invalid execution mode.');
  const mode=rawMode.toUpperCase() as TradingRiskValues['execution_mode'];
  const booleanValue=(key:'autonomous_enabled'|'emergency_stop',fallback:boolean)=>{
    const value=patch[key]??current[key]??fallback;
    if(typeof value!=='boolean') throw new Error(`Invalid ${key}; a boolean value is required.`);
    return value;
  };
  const numberValue=(key:string,fallback:number)=>Number(patch[key]??current[key]??fallback);
  const maxOrder=numberValue('max_order_usd',100);
  const maxPosition=numberValue('max_position_usd',500);
  const maxLoss=numberValue('max_daily_loss_usd',50);
  const maxTrades=numberValue('max_trades',10);
  const maxLeverage=numberValue('max_leverage',1);
  if(![maxOrder,maxPosition,maxLoss,maxLeverage].every(Number.isFinite)||
    maxOrder<=0||maxPosition<=0||maxLoss<=0||maxLeverage<1||maxLeverage>125||
    !Number.isSafeInteger(maxTrades)||maxTrades<1||maxTrades>10_000) throw new Error('Invalid risk limits.');
  const symbolsRaw=patch.allowed_symbols??current.allowed_symbols??[];
  if(!Array.isArray(symbolsRaw)||symbolsRaw.length>100||symbolsRaw.some(x=>typeof x!=='string'||!/^[A-Za-z0-9]{2,20}$/.test(x.trim()))) throw new Error('Invalid allowed symbols.');
  const symbols=[...new Set(symbolsRaw.map(x=>(x as string).trim().toUpperCase()))];
  const exchangesRaw=patch.allowed_exchanges??current.allowed_exchanges??['binance'];
  if(!Array.isArray(exchangesRaw)||exchangesRaw.length>5||exchangesRaw.some(x=>typeof x!=='string'||!['binance','toobit'].includes(x.trim().toLowerCase()))) throw new Error('Invalid allowed exchanges.');
  const exchanges=[...new Set(exchangesRaw.map(x=>(x as string).trim().toLowerCase()))];
  return {max_order_usd:maxOrder,max_position_usd:maxPosition,max_daily_loss_usd:maxLoss,max_trades:maxTrades,max_leverage:maxLeverage,allowed_symbols:symbols,allowed_exchanges:exchanges,execution_mode:mode,autonomous_enabled:booleanValue('autonomous_enabled',false),emergency_stop:booleanValue('emergency_stop',true)};
}
