import { expect,it,vi } from 'vitest';
import { ROLE_GRANTS } from '../../contracts/permissions';
import { requests } from '../../modules/billing/ui/client';
import type { Me } from '../api';
// QA 5 ديسمبر: شاشة «طلبات الدفع» كانت بتطلع «فيه بيانات مش متوقعة في الطلب» لأن العميل كان بيبعت count=1
// والسيرفر بيرفض أي باراميتر غير family_id/status/limit/cursor (400 field_unknown).
it('requests() ما بتبعتش count للسيرفر', async () => {
  const me:Me={user:{id:'u',name:'x',username:'x',role:'owner',totp_enabled:true,mfa_required:true},permissions:Object.keys(ROLE_GRANTS.owner)};
  const urls:string[]=[];
  vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
    urls.push(url);
    return new Response(JSON.stringify({rows:[],next_cursor:null}),{status:200,headers:{'content-type':'application/json'}});
  }));
  await requests(me,new AbortController().signal);
  expect(urls[0]).not.toContain('count=');
  expect(urls[0]).toContain('/billing/payment-requests');
  vi.unstubAllGlobals();
});
