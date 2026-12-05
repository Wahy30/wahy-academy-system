import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROLE_GRANTS } from '../../../../contracts/permissions';
import { STAGE_KEYS, type StageKey } from '../../../../contracts/types';
import type { Me, Role } from '../../../../web/api';
import type { FamilyCard } from '../../../families/ui/client';
import { Pipeline } from '../Pipeline';
import { applyMove, cardsForStage, initialBoard, mergeBoardPage } from '../board-state';
import { canMoveCard, getBoard, moveBody, moveCard, moveTargets, type Board, type BoardCard, type MoveAck, type MoveBody } from '../client';

const self='fictional-staff',id='fictional-family',stamp='2026-01-01T12:00:00.000Z',secret='FICTIONAL_PRIVATE_SENTINEL';
const me=(role:Role):Me=>({user:{id:self,name:'موظف تجريبي',username:'fictional',role,totp_enabled:true,mfa_required:false},permissions:Object.keys(ROLE_GRANTS[role])});
const card=(patch:Partial<BoardCard>={}):BoardCard=>({id,parent_name:'أسرة تجريبية',priority:null,stage_key:'new_conversation',cache_pending:false,next_step:secret,next_step_at:stamp,assignee_id:self,out_of_market:false,contact_opt_out:false,stage_since:stamp,expected_last_history_id:null,...patch});
const columnLabel=(stage:StageKey)=>'مرحلة تجريبية '+stage;
const board=(cards:BoardCard[]=[card()],cachedStage:StageKey='new_conversation',cursor:string|null=null):Board=>({columns:STAGE_KEYS.map(stage=>({stage_key:stage,label:columnLabel(stage),count:stage===cachedStage?cards.length:0,cards:stage===cachedStage?cards:[],next_cursor:stage===cachedStage?cursor:null}))});
const ack=(patch:Partial<MoveAck>={}):MoveAck=>({family_id:id,stage_key:'qualified',expected_last_history_id:'fictional-history-1',stage_since:stamp,history_id:'fictional-history-1',...patch});
const family=(anonymized=false):FamilyCard=>({family:{id,parent_name:'أسرة تجريبية',source_key:'website',stage_key:'new_conversation',priority:null,next_step:secret,next_step_at:stamp,assignee_id:self,out_of_market:false,contact_opt_out:false,ads_opt_out:false,timezone:null,updated_at:stamp,email:null,country:null,state_city:null,language:null,notes:null,timezone_source:'auto',anonymized_at:anonymized?stamp:null,merged_into_id:null,deleted_at:null},contacts:[],children:[],qualification_answers:[],objections:[]});
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const signal=()=>new AbortController().signal;
describe('pipeline sales guards',()=>{
  let host:HTMLDivElement,root:Root,transport:ReturnType<typeof vi.fn>,current:Board,detail:FamilyCard,conflict:boolean,serverFailure:boolean,postAck:MoveAck,more:Board;
  beforeEach(()=>{
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);
    current=board();detail=family();conflict=false;serverFailure=false;postAck=ack();more={columns:[]};
    transport=vi.fn(async(url:string,init?:RequestInit)=>{
      const u=new URL(url,'https://example.invalid');
      if(u.pathname==='/api/pipeline/board')return response(u.searchParams.has('cursor')?more:current);
      if(u.pathname==='/api/families/'+id)return response(detail);
      if(u.pathname==='/api/settings/labels/lost_reasons')return response({labels:[{key:'price',label:'سبب سعر مخصص',default_label:'سعر',customized:true}]});
      if(u.pathname==='/api/settings/labels/disqualify_reasons')return response({labels:[{key:'out_of_market',label:'خارج السوق مخصص',default_label:'خارج السوق',customized:true}]});
      if(u.pathname==='/api/pipeline/families/'+id+'/move'&&init?.method==='POST'){
        if(serverFailure)return response({error:{code:'internal',message:secret}},500);
        if(conflict){current=board([card({stage_key:'trial_booked',expected_last_history_id:'fictional-new-server-token'})],'trial_booked');return response({error:{code:'conflict',message:secret}},409);}
        return response(postAck);
      }
      return response({error:{code:'not_found',message:secret}},404);
    });vi.stubGlobal('fetch',transport);
  });
  afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.restoreAllMocks();vi.unstubAllGlobals();});
  const render=async(role:Role)=>{await act(async()=>root.render(<Pipeline me={me(role)} onOpenFamily={vi.fn()}/>));};
  const button=(name:string)=>[...host.querySelectorAll('button')].find(b=>b.textContent===name);
  const click=async(name:string)=>{const b=button(name);expect(b).toBeDefined();await act(async()=>b!.click());};
  const requests=(method:string,path:string)=>transport.mock.calls.filter(c=>c[1]?.method===method&&new URL(String(c[0]),'https://example.invalid').pathname===path);
  const posts=()=>requests('POST','/api/pipeline/families/'+id+'/move');
  const choose=async(value:string,index=0)=>{const el=host.querySelectorAll('select')[index];expect(el).toBeDefined();await act(async()=>{el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));});};
  it('does_not_fetch_board_without_read_permission',async()=>{
    await render('teacher');expect(transport).not.toHaveBeenCalled();
    await expect(getBoard(me('teacher'),signal())).rejects.toMatchObject({code:'forbidden'});expect(transport).not.toHaveBeenCalled();
  });
  it('blocks_move_for_read_only_user',async()=>{
    await render('marketing');expect(host.textContent).toContain('أسرة تجريبية');expect(button('نقل بطاقة الأسرة')).toBeUndefined();
    const body=moveBody(card(),'qualified','','')!;
    await expect(moveCard(me('marketing'),card(),body,signal())).rejects.toMatchObject({code:'forbidden'});expect(posts()).toHaveLength(0);
  });
  it('blocks_move_outside_sales_scope',async()=>{
    const outside=card({assignee_id:'fictional-other-staff'});
    expect(canMoveCard(me('sales'),outside)).toBe(false);
    await expect(moveCard(me('sales'),outside,moveBody(outside,'qualified','','')!,signal())).rejects.toMatchObject({code:'forbidden'});expect(posts()).toHaveLength(0);
  });
  it('hides_private_board_notes_without_phone_permission',async()=>{
    await render('marketing');expect(host.textContent).toContain('أسرة تجريبية');expect(host.textContent).not.toContain(secret);
  });
  it('blocks_event_only_stage_targets',()=>{
    for(const stage of ['paid','active'] as const){expect(moveTargets('new_conversation')).not.toContain(stage);expect(moveBody(card(),stage,'','')).toBeNull();}
    expect(moveTargets('new_conversation')).not.toContain('new_conversation');expect(moveBody(card(),'new_conversation','','')).toBeNull();
    expect(moveTargets('new_conversation')).toContain('subscribed_unpaid');
  });
  it('requires_correct_terminal_stage_reason',()=>{
    expect(moveBody(card(),'lost','','')).toBeNull();expect(moveBody(card(),'lost','out_of_market','')).toBeNull();
    expect(moveBody(card(),'disqualified','price','')).toBeNull();expect(moveBody(card(),'qualified','price','')).toBeNull();
    expect(moveBody(card(),'lost','price','')?.reason_key).toBe('price');
    expect(moveBody(card(),'disqualified','out_of_market','')?.reason_key).toBe('out_of_market');
  });
  it('sends_explicit_null_history_token',async()=>{
    const body=moveBody(card(),'qualified','','')!;expect(body).toEqual({to_stage_key:'qualified',expected_last_history_id:null});
    await moveCard(me('sales'),card(),body,signal());expect(JSON.parse(String(posts()[0][1]?.body))).toEqual(body);
  });
  it('uses_latest_move_response_token',()=>{
    const s=applyMove(initialBoard(board()),ack());const moved=cardsForStage(s,'qualified')[0];
    expect(moveBody(moved,'trial_booked','','')).toEqual({to_stage_key:'trial_booked',expected_last_history_id:'fictional-history-1'});
  });
  it('places_cache_pending_card_by_actual_stage',()=>{
    const s=initialBoard(board([card({stage_key:'qualified',cache_pending:true})],'new_conversation'));
    expect(cardsForStage(s,'new_conversation')).toHaveLength(0);expect(cardsForStage(s,'qualified').map(c=>c.id)).toEqual([id]);
  });
  it('deduplicates_cards_across_columns',()=>{
    const duplicate=board([card({stage_key:'qualified',cache_pending:true})],'qualified');
    const s=mergeBoardPage(initialBoard(board()),duplicate);
    expect(s.cards.map(c=>c.id)).toEqual([id]);expect(cardsForStage(s,'qualified')).toHaveLength(1);expect(cardsForStage(s,'new_conversation')).toHaveLength(0);
  });
  it('does_not_overwrite_move_with_stale_read',()=>{
    const moved=applyMove(initialBoard(board()),ack());const stale=mergeBoardPage(moved,board());
    expect(cardsForStage(stale,'qualified')[0]?.expected_last_history_id).toBe('fictional-history-1');expect(cardsForStage(stale,'new_conversation')).toHaveLength(0);
  });
  it('rejects_stale_move_token_and_malformed_ack',async()=>{
    const body:MoveBody={to_stage_key:'qualified',expected_last_history_id:'fictional-stale'};
    await expect(moveCard(me('sales'),card(),body,signal())).rejects.toMatchObject({code:'validation'});expect(posts()).toHaveLength(0);
    postAck=ack({history_id:'fictional-wrong'});await expect(moveCard(me('sales'),card(),moveBody(card(),'qualified','','')!,signal())).rejects.toMatchObject({code:'internal'});
  });
  it('blocks_move_for_anonymized_card',async()=>{
    detail=family(true);await render('sales');await click('نقل بطاقة الأسرة');expect(host.textContent).toContain('بطاقة الأسرة مش متاحة للتعديل');
    expect(button('تأكيد النقل')?.disabled).toBe(true);expect(host.querySelector('fieldset')?.disabled).toBe(true);expect(posts()).toHaveLength(0);
  });
  it('uses_only_catalog_reasons_for_terminal_move',async()=>{
    await render('sales');await click('نقل بطاقة الأسرة');await choose('lost');
    expect(button('تأكيد النقل')?.disabled).toBe(true);expect(host.textContent).toContain('سبب سعر مخصص');expect(host.textContent).not.toContain('خارج السوق مخصص');
    await choose('price',1);expect(button('تأكيد النقل')?.disabled).toBe(false);
    await choose('disqualified');expect(button('تأكيد النقل')?.disabled).toBe(true);expect(host.textContent).toContain('خارج السوق مخصص');
  });
  it('supports_keyboard_move_without_drag',async()=>{
    await render('sales');const move=button('نقل بطاقة الأسرة');expect(move?.type).toBe('button');expect(move?.disabled).toBe(false);
    await click('نقل بطاقة الأسرة');const select=host.querySelector('select');expect(select).toBeInstanceOf(HTMLSelectElement);expect(document.activeElement).toBe(select);await choose('qualified');expect(button('تأكيد النقل')?.type).toBe('submit');
    await act(async()=>host.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
    expect(posts()).toHaveLength(1);expect(JSON.parse(String(posts()[0][1]?.body))).toEqual({to_stage_key:'qualified',expected_last_history_id:null});
    expect([...host.querySelectorAll('section[aria-label]')].find(el=>el.getAttribute('aria-label')===columnLabel('qualified'))?.textContent).toContain('أسرة تجريبية');
  });
  it('requires_board_review_after_uncertain_move',async()=>{
    serverFailure=true;await render('sales');await click('نقل بطاقة الأسرة');await choose('qualified');await click('تأكيد النقل');
    expect(posts()).toHaveLength(1);expect(button('نقل بطاقة الأسرة')?.disabled).toBe(true);expect(button('تحديث اللوحة')?.disabled).toBe(true);
    expect(requests('GET','/api/pipeline/board')).toHaveLength(1);
    await click('مراجعة اللوحة من السيستم');expect(requests('GET','/api/pipeline/board')).toHaveLength(2);
    expect(posts()).toHaveLength(1);expect(button('نقل بطاقة الأسرة')?.disabled).toBe(false);
  });
  it('refreshes_after_conflict_without_replay',async()=>{
    conflict=true;await render('sales');await click('نقل بطاقة الأسرة');await choose('qualified');await click('تأكيد النقل');
    expect(posts()).toHaveLength(1);expect(requests('GET','/api/pipeline/board')).toHaveLength(2);expect(button('تأكيد النقل')).toBeUndefined();
    expect([...host.querySelectorAll('section[aria-label]')].find(el=>el.getAttribute('aria-label')===columnLabel('trial_booked'))?.textContent).toContain('أسرة تجريبية');expect(host.textContent).toContain('البيانات اتغيّرت');
  });
  it('loads_column_cursor_only_for_selected_stage',async()=>{
    const cursor=stamp+'|'+id;current=board([card()],'new_conversation',cursor);
    more={columns:[{stage_key:'new_conversation',label:columnLabel('new_conversation'),count:2,cards:[card({id:'fictional-second',parent_name:'أسرة ثانية'})],next_cursor:null}]};
    await render('sales');await click('عرض المزيد');
    const calls=requests('GET','/api/pipeline/board');expect(calls).toHaveLength(2);
    const q=new URL(String(calls[1][0]),'https://example.invalid').searchParams;expect(q.get('stage')).toBe('new_conversation');expect(q.get('cursor')).toBe(cursor);
    expect(host.textContent).toContain('أسرة ثانية');expect(host.textContent).toContain('أسرة تجريبية');expect(button('عرض المزيد')).toBeUndefined();
  });
});
