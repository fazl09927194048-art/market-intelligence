export type ValidatedFuturesCandle = {
  time: number; open: number; high: number; low: number; close: number; volume: number;
  closeTime: number; quoteVolume: number; trades: number;
  takerBuyBaseVolume: number; takerBuyQuoteVolume: number;
};
export type ValidatedBookLevel = { price: number; quantity: number; value: number };

const INTERVAL_MS: Record<string, number> = {
  '1m': 60_000, '3m': 180_000, '5m': 300_000, '15m': 900_000,
  '30m': 1_800_000, '1h': 3_600_000, '2h': 7_200_000,
  '4h': 14_400_000, '6h': 21_600_000, '8h': 28_800_000,
  '12h': 43_200_000, '1d': 86_400_000, '3d': 259_200_000,
  '1w': 604_800_000, '1M': 2_592_000_000,
};
function intervalDurationMs(interval: string, openTime: number): number {
  if (interval === '1M') {
    const date = new Date(openTime);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) -
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  }
  return INTERVAL_MS[interval] ?? 0;
}
const finite = (value: unknown): number | null => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};


/** Returns false for missing intervals; indicators must not bridge silent candle gaps. */
export function hasContiguousFuturesCandles(candles: Array<{ time: number }>, interval: string): boolean {
  if (!Array.isArray(candles) || candles.length < 2) return Array.isArray(candles);
  if (!(INTERVAL_MS[interval] || interval === '1M')) return false;
  for (let i = 1; i < candles.length; i++) {
    const previous = candles[i - 1]?.time;
    const current = candles[i]?.time;
    if (!Number.isSafeInteger(previous) || !Number.isSafeInteger(current)) return false;
    const expected = interval === '1M'
      ? Date.UTC(new Date(previous).getUTCFullYear(), new Date(previous).getUTCMonth() + 1, 1)
      : previous + INTERVAL_MS[interval];
    if (current !== expected) return false;
  }
  return true;
}

/** Validates Binance USD-M Futures kline rows before exposing them to analysis clients. */
export function validateFuturesKlineRows(rows: unknown, interval: string, now = Date.now()): {
  candles: ValidatedFuturesCandle[]; rejected: number;
} {
  if (!Array.isArray(rows) || !(INTERVAL_MS[interval] || interval === '1M') || !Number.isFinite(now) || now <= 0) {
    return { candles: [], rejected: Array.isArray(rows) ? rows.length : 0 };
  }
  const candles: ValidatedFuturesCandle[] = [];
  let rejected = 0;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 11) { rejected++; continue; }
    const [time, open, high, low, close, volume, closeTime, quoteVolume, trades, takerBuyBaseVolume, takerBuyQuoteVolume] =
      row.map(finite);
    const numbers = [time, open, high, low, close, volume, closeTime, quoteVolume, trades, takerBuyBaseVolume, takerBuyQuoteVolume];
    if (numbers.some(value => value === null)) { rejected++; continue; }
    const t = time as number, ct = closeTime as number;
    const o = open as number, h = high as number, l = low as number, c = close as number;
    const v = volume as number, qv = quoteVolume as number, count = trades as number;
    const buyBase = takerBuyBaseVolume as number, buyQuote = takerBuyQuoteVolume as number;
    if (!Number.isSafeInteger(t) || !Number.isSafeInteger(ct) || !Number.isSafeInteger(count) ||
        t < 0 || t > now + 30_000 || ct < t || ct >= t + intervalDurationMs(interval, t) + 2_000 ||
        o <= 0 || h <= 0 || l <= 0 || c <= 0 || v < 0 || qv < 0 || count < 0 ||
        buyBase < 0 || buyBase > v + Math.max(1e-10, v * 1e-8) ||
        buyQuote < 0 || buyQuote > qv + Math.max(1e-8, qv * 1e-8) ||
        h < Math.max(o, c) || l > Math.min(o, c) || h < l) { rejected++; continue; }
    candles.push({ time:t, open:o, high:h, low:l, close:c, volume:v, closeTime:ct,
      quoteVolume:qv, trades:count, takerBuyBaseVolume:buyBase, takerBuyQuoteVolume:buyQuote });
  }
  candles.sort((a,b)=>a.time-b.time);
  const unique = candles.filter((candle,index) => index === 0 || candles[index-1].time !== candle.time);
  return { candles: unique, rejected: rejected + candles.length - unique.length };
}


/** Calculates an accurate history window for Bybit, including calendar-based monthly candles. */
export function marketKlineWindowStart(interval: string, limit: number, endTime: number): number | null {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000 || !Number.isFinite(endTime) || endTime <= 0) return null;
  if (interval === '1M') {
    const end = new Date(endTime);
    if (!Number.isFinite(end.getTime())) return null;
    const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1));
    start.setUTCMonth(start.getUTCMonth() - limit);
    return start.getTime();
  }
  const duration = INTERVAL_MS[interval];
  return duration ? endTime - duration * limit : null;
}

export type ValidatedOkxCandle = { time:number; open:number; high:number; low:number; close:number; volume:number };

/** Validates OKX V5 candle arrays [ts,o,h,l,c,vol,volCcy,volCcyQuote,confirm]. */
export function validateOkxKlineRows(rows:unknown, interval:string, market:'SPOT'|'FUTURES', now=Date.now()): {candles:ValidatedOkxCandle[];rejected:number} {
 const allowed=['1m','5m','15m','30m','1h','4h','1d','1w'];
 if(!Array.isArray(rows)||!allowed.includes(interval)||!['SPOT','FUTURES'].includes(market)||!Number.isFinite(now)||now<=0)return {candles:[],rejected:Array.isArray(rows)?rows.length:0};
 const candles:ValidatedOkxCandle[]=[];let rejected=0;
 for(const row of rows){
  if(!Array.isArray(row)||row.length<9){rejected++;continue;}
  const time=finite(row[0]),open=finite(row[1]),high=finite(row[2]),low=finite(row[3]),close=finite(row[4]),volume=finite(market==='FUTURES'?row[6]:row[5]),confirm=row[8];
  if(time===null||open===null||high===null||low===null||close===null||volume===null||!Number.isSafeInteger(time)||time<=0||time>now+30000||open<=0||high<=0||low<=0||close<=0||volume<0||high<Math.max(open,close,low)||low>Math.min(open,close,high)||!['0','1',0,1].includes(confirm)){rejected++;continue;}
  candles.push({time,open,high,low,close,volume});
 }
 candles.sort((a,b)=>a.time-b.time);const unique=candles.filter((x,i)=>i===0||candles[i-1].time!==x.time);
 return {candles:unique,rejected:rejected+candles.length-unique.length};
}

export type ValidatedBybitCandle = { time:number; open:number; high:number; low:number; close:number; volume:number };

/** Validates Bybit V5 kline arrays (reverse chronological at source) and returns sorted unique candles. */
export function validateBybitKlineRows(rows:unknown, interval:string, now=Date.now()): {candles:ValidatedBybitCandle[];rejected:number} {
 if(!Array.isArray(rows)||!(INTERVAL_MS[interval]||interval==='1M')||!Number.isFinite(now)||now<=0)return {candles:[],rejected:Array.isArray(rows)?rows.length:0};
 const candles:ValidatedBybitCandle[]=[];let rejected=0;
 for(const row of rows){
  if(!Array.isArray(row)||row.length<6){rejected++;continue;}
  const [time,open,high,low,close,volume]=row.slice(0,6).map(finite);
  if([time,open,high,low,close,volume].some(v=>v===null)||!Number.isSafeInteger(time)||time!<=0||time!>now+30_000||open!<=0||high!<=0||low!<=0||close!<=0||volume!<0||high!<Math.max(open!,close!,low!)||low!>Math.min(open!,close!)){rejected++;continue;}
  candles.push({time:time!,open:open!,high:high!,low:low!,close:close!,volume:volume!});
 }
 candles.sort((x,y)=>x.time-y.time);const unique=candles.filter((x,i)=>i===0||candles[i-1].time!==x.time);
 return {candles:unique,rejected:rejected+candles.length-unique.length};
}

export type ValidatedToobitCandle = {
  time: number; open: number; high: number; low: number; close: number; volume: number;
  quoteVolume?: number; trades?: number; takerBuyBaseVolume?: number; takerBuyQuoteVolume?: number;
};

/** Validates Toobit's kline schema; index 6 is deprecated, not Binance closeTime. */
export function validateToobitKlineRows(rows: unknown, interval: string, now = Date.now()): {
  candles: ValidatedToobitCandle[]; rejected: number;
} {
  if (!Array.isArray(rows) || !INTERVAL_MS[interval] || !Number.isFinite(now) || now <= 0) {
    return { candles: [], rejected: Array.isArray(rows) ? rows.length : 0 };
  }
  const candles: ValidatedToobitCandle[] = [];
  let rejected = 0;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) { rejected++; continue; }
    const [rawTime, rawOpen, rawHigh, rawLow, rawClose, rawVolume] = row;
    const time = finite(rawTime), open = finite(rawOpen), high = finite(rawHigh);
    const low = finite(rawLow), close = finite(rawClose), volume = finite(rawVolume);
    const quoteVolume = row.length > 7 ? finite(row[7]) : null;
    const trades = row.length > 8 ? finite(row[8]) : null;
    const takerBuyBaseVolume = row.length > 9 ? finite(row[9]) : null;
    const takerBuyQuoteVolume = row.length > 10 ? finite(row[10]) : null;
    if (time === null || open === null || high === null || low === null || close === null || volume === null ||
        (row.length > 7 && quoteVolume === null) || (row.length > 8 && trades === null) ||
        (row.length > 9 && takerBuyBaseVolume === null) || (row.length > 10 && takerBuyQuoteVolume === null) ||
        !Number.isSafeInteger(time) || time <= 0 || time > now + 30_000 ||
        open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0 ||
        high < Math.max(open, close, low) || low > Math.min(open, close, high) ||
        (quoteVolume !== null && quoteVolume < 0) ||
        (trades !== null && (!Number.isSafeInteger(trades) || trades < 0)) ||
        (takerBuyBaseVolume !== null && (takerBuyBaseVolume < 0 || takerBuyBaseVolume > volume + Math.max(1e-10, volume * 1e-8))) ||
        (takerBuyQuoteVolume !== null && (takerBuyQuoteVolume < 0 || (quoteVolume !== null && takerBuyQuoteVolume > quoteVolume + Math.max(1e-8, quoteVolume * 1e-8))))) {
      rejected++; continue;
    }
    candles.push({
      time, open, high, low, close, volume,
      ...(quoteVolume === null ? {} : { quoteVolume }),
      ...(trades === null ? {} : { trades }),
      ...(takerBuyBaseVolume === null ? {} : { takerBuyBaseVolume }),
      ...(takerBuyQuoteVolume === null ? {} : { takerBuyQuoteVolume }),
    });
  }
  candles.sort((a,b)=>a.time-b.time);
  const unique = candles.filter((candle,index)=>index===0||candles[index-1].time!==candle.time);
  return { candles: unique, rejected: rejected + candles.length - unique.length };
}

/** Parses a depth snapshot without allowing NaN, zero, negative or crossed books downstream. */
export function validateOrderBookLevels(bidsInput: unknown, asksInput: unknown): {
  bids: ValidatedBookLevel[]; asks: ValidatedBookLevel[]; valid: boolean;
} {
  const parse = (input: unknown): ValidatedBookLevel[] => {
    if (!Array.isArray(input)) return [];
    return input.flatMap((row): ValidatedBookLevel[] => {
      if (!Array.isArray(row) || row.length < 2) return [];
      const price = finite(row[0]), quantity = finite(row[1]);
      if (price === null || quantity === null || price <= 0 || quantity <= 0) return [];
      const value = price * quantity;
      if (!Number.isFinite(value) || value <= 0) return [];
      return [{ price, quantity, value }];
    });
  };
  const bids = parse(bidsInput).sort((a,b)=>b.price-a.price);
  const asks = parse(asksInput).sort((a,b)=>a.price-b.price);
  return { bids, asks, valid: bids.length > 0 && asks.length > 0 && bids[0].price < asks[0].price };
}
