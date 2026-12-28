import test from 'node:test';
import assert from 'node:assert/strict';
import {newDeck,validateDeck,backdropOf} from '../src/runtime/deck.js';
import {paintAt} from '../src/runtime/delivery.js';

const label={type:'text',id:'text',text:'标题',color:'FFFFFF',x:65,y:82,w:70,h:36,fontSize:25};
const plate={type:'shape',shape:'rect',id:'base',x:0,y:0,w:200,h:200,fill:'FFFFFE'};
function check(mask,heading=label){
  const slide={id:'start',background:'081628',elements:[mask,heading]};
  const deck={...newDeck({id:'test'}),slides:[slide]};
  return {tone:backdropOf(deck,slide,1),low:validateDeck(deck).issues.some(i=>i.code==='LOW_CONTRAST')};
}
test('actual painted region determines label contrast including cutouts, curves and rotations',()=>{
  assert.equal(check(plate).low,true);
  for(const path of [
    'M500 8 L517 60 L483 60 Z',
    'M0 0 L1000 0 L1000 1000 L0 1000 Z M200 200 L800 200 L800 800 L200 800 Z',
    'M0 0 Q500 200 1000 0 L0 0 Z'
  ])assert.deepEqual(check({...plate,shape:'custom',path}),{tone:'081628',low:false});
  assert.equal(check({...plate,shape:'custom',path:'M20 20 L980 20 L980 980 L20 980 Z'}).low,true);
  assert.equal(paintAt({...plate,shape:'ellipse'},2,4),false);
  assert.equal(paintAt({...plate,shape:'roundRect',radius:40},2,4),false);
  assert.equal(paintAt({...plate,w:20,rot:90},92,100),true);
});
test('a mask that exits by the automatic title reveal does not remain its backdrop',()=>{
  const reveal={...label,motion:{effect:'fade',trigger:'with',fromStart:true,delay:800,duration:800}};
  const mask={...plate,motion:{effect:'fade-out',trigger:'with',duration:1000}};
  assert.equal(check(mask,reveal).low,false);
  assert.equal(check(mask,label).low,true);
  assert.equal(check({...mask,motion:{...mask.motion,trigger:'click'}},reveal).low,true);
  assert.equal(check({...mask,motion:{...mask.motion,duration:2200}},reveal).low,true);
});
