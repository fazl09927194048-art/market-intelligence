export type LearningWriteAccess={allowed:boolean;configured:boolean};
export function checkLearningWriteAccess(request:Request,options:{token?:string;production?:boolean}={}):LearningWriteAccess{
 const expected=options.token??(process.env.DRO_LEARNING_TOKEN||process.env.FORECAST_EVALUATION_TOKEN||process.env.CRON_SECRET||'');
 const production=options.production??process.env.NODE_ENV==='production';
 if(!expected)return {allowed:!production,configured:false};
 const authorization=request.headers.get('authorization')||'';
 const headerToken=request.headers.get('x-dro-learning-token')||'';
 return {allowed:authorization===`Bearer ${expected}`||headerToken===expected,configured:true};
}
