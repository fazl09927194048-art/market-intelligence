export function planPhoneCommand(message:string){
 const m=message.trim().toLowerCase();
 if(/\bback\b/.test(m)||/برگرد|عقب/.test(m))return {actionType:'BACK',payload:{}};
 if(/\bhome\b/.test(m)||/خانه|صفحه اصلی/.test(m))return {actionType:'HOME',payload:{}};
 if(/\brecent\b/.test(m)||/برنامه قبلی|برنامه های اخیر|برنامه‌های اخیر|برنامه‌های قبلی/.test(m))return {actionType:'RECENT',payload:{}};
 if(/بالا بکش|\bscroll\s+up\b/.test(m))return {actionType:'SCROLL',payload:{direction:'up',amount:0.7}};
 if(/\bscroll\b|پایین بکش|صفحه رو پایین/.test(m))return {actionType:'SCROLL',payload:{direction:'down',amount:0.7}};
 return null;
}
