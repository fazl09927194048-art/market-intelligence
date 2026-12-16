export function calculateOrderNotional(input:{quantity?:number;quoteQuantity?:number;referencePrice?:number}):number|null{
 const {quantity,quoteQuantity,referencePrice}=input;
 if(quantity!==undefined&&quoteQuantity!==undefined&&quantity>0&&quoteQuantity>0)return null;
 if(quoteQuantity!==undefined)return Number.isFinite(quoteQuantity)&&quoteQuantity>0?quoteQuantity:null;
 if(quantity===undefined||!Number.isFinite(quantity)||quantity<=0)return null;
 if(referencePrice===undefined||!Number.isFinite(referencePrice)||referencePrice<=0)return null;
 const value=quantity*referencePrice;
 return Number.isFinite(value)&&value>0?value:null;
}
