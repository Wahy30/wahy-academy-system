import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ROLE_GRANTS } from '../../../../contracts/permissions';
import type { Me } from '../../../../web/api';
import type { FamilyCard } from '../../../families/ui/client';
import type { Board, BoardCard, MoveBody, MoveAck } from '../client';
import { Pipeline } from '../Pipeline';

const probe=vi.hoisted(()=>({onMove:null as ((body:MoveBody)=>void)|null,run:vi.fn()}));
// Fault injection at the hook boundary: retain a live view of the real hook state
// so a retained dialog callback can observe uncertainty even after its dialog disappears.
// The actual hook still owns the write lock, network call and uncertain result.
vi.mock('../../../../web/useMutation',async importOriginal=>{
  const actual=await importOriginal<typeof import('../../../../web/useMutation')>();
  const {useRef}=await import('react');
  return {...actual,useMutation:()=>{
    const state=actual.useMutation(),latest=useRef(state);latest.current=state;
    const facade=useRef<ReturnType<typeof actual.useMutation>|null>(null);
    if(!facade.current)facade.current={
      get pending(){return latest.current.pending;},
      get message(){return latest.current.message;},
      get uncertain(){return latest.current.uncertain;},
      run:<T,>(operation:(signal:AbortSignal)=>Promise<T>)=>{probe.run();return latest.current.run(operation);},
      resetAfterReview:()=>latest.current.resetAfterReview(),
    };
    return facade.current;
  }};
});
vi.mock('../MoveCardDialog',async importOriginal=>{
  const actual=await importOriginal<typeof import('../MoveCardDialog')>();
  return {...actual,MoveCardDialog:(props:Parameters<typeof actual.MoveCardDialog>[0])=>{
    useLayoutEffect(()=>{probe.onMove=props.onMove;},[props.onMove]);
    return <actual.MoveCardDialog {...props}/>;
  }};
});

const self='fictional-staff',id='fictional-family',stamp='2026-01-01T12:00:00.000Z';
const sales:Me={user:{id:self,name:'موظف تجريبي',username:'fictional',role:'sales',totp_enabled:true,mfa_required:false},permissions:Object.keys(ROLE_GRANTS.sales)};
const card:BoardCard={id,parent_name:'أسرة تجريبية',priority:null,stage_key:'new_conversation',cache_pending:false,next_step:'متابعة تجريبية',next_step_at:stamp,assignee_id:self,out_of_market:false,contact_opt_out:false,stage_since:stamp,expected_last_history_id:null};
const board:Board={columns:[{stage_key:'new_conversation',label:'مرحلة أولى تجريبية',count:1,cards:[card],next_cursor:null},{stage_key:'qualified',label:'مرحلة ثانية تجريبية',count:0,cards:[],next_cursor:null}]};
const detail:FamilyCard={family:{id,parent_name:card.parent_name,priority:null,stage_key:card.stage_key,source_key:'website',next_step:card.next_step,next_step_at:stamp,assignee_id:self,out_of_market:false,contact_opt_out:false,ads_opt_out:false,timezone:null,updated_at:stamp,email:null,country:null,state_city:null,language:null,notes:null,timezone_source:'auto',anonymized_at:null,merged_into_id:null,deleted_at:null},contacts:[],children:[],qualification_answers:[],objections:[]};
const ack:MoveAck={family_id:id,stage_key:'qualified',expected_last_history_id:'fictional-history',history_id:'fictional-history',stage_since:stamp};
const body:MoveBody={to_stage_key:'qualified',expected_last_history_id:null};
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status});
let root:Root,host:HTMLDivElement;
beforeEach(()=>{
  probe.onMove=null;probe.run.mockClear();vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();probe.onMove=null;vi.unstubAllGlobals();});
it('submit_does_not_forward_move_to_mutation_while_uncertain_until_review',async()=>{
  let writes=0,reads=0;
  const fetchMock=vi.fn(async(url:string,init?:RequestInit)=>{
    if(url.startsWith('/api/pipeline/board?')){reads++;return response(board);}
    if(url==='/api/families/'+id)return response(detail);
    if(url==='/api/pipeline/families/'+id+'/move'&&init?.method==='POST'){writes++;return writes===1?response({error:{code:'internal'}},500):response(ack);}
    return response({error:{code:'not_found'}},404);
  });
  vi.stubGlobal('fetch',fetchMock);
  const button=(name:string)=>[...host.querySelectorAll('button')].find(b=>b.textContent===name);
  async function click(name:string){const b=button(name);expect(b).toBeDefined();await act(async()=>b!.click());}
  async function choose(){const select=host.querySelector('select');expect(select).toBeTruthy();await act(async()=>{select!.value='qualified';select!.dispatchEvent(new Event('change',{bubbles:true}));});}
  await act(async()=>root.render(<Pipeline me={sales} onOpenFamily={vi.fn()}/>));
  await click('نقل بطاقة الأسرة');await choose();
  const retainedSubmit=probe.onMove;expect(typeof retainedSubmit).toBe('function');
  await click('تأكيد النقل');
  expect(writes).toBe(1);expect(reads).toBe(1);expect(probe.run).toHaveBeenCalledTimes(1);
  expect(button('تأكيد النقل')).toBeUndefined();expect(button('نقل بطاقة الأسرة')?.disabled).toBe(true);
  // Bypass the hidden dialog deliberately: assert the submit guard itself, not
  // merely useMutation's independent protection against sending another POST.
  await act(async()=>{retainedSubmit!(body);});
  expect(probe.run).toHaveBeenCalledTimes(1);expect(writes).toBe(1);
  await click('مراجعة اللوحة من السيستم');
  expect(reads).toBe(2);expect(button('نقل بطاقة الأسرة')?.disabled).toBe(false);
  await click('نقل بطاقة الأسرة');await choose();await click('تأكيد النقل');
  expect(probe.run).toHaveBeenCalledTimes(2);expect(writes).toBe(2);
  expect(button('تأكيد النقل')).toBeUndefined();
});
