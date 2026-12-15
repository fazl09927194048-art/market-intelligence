import test from 'node:test';
import assert from 'node:assert/strict';
import { planPhoneCommand } from '../app/api/phone-control/command/route';

test('maps scroll up and down to distinct directions',()=>{
 assert.deepEqual(planPhoneCommand('scroll up'),{actionType:'SCROLL',payload:{direction:'up',amount:0.7}});
 assert.deepEqual(planPhoneCommand('scroll down'),{actionType:'SCROLL',payload:{direction:'down',amount:0.7}});
 assert.deepEqual(planPhoneCommand('بالا بکش'),{actionType:'SCROLL',payload:{direction:'up',amount:0.7}});
 assert.deepEqual(planPhoneCommand('پایین بکش'),{actionType:'SCROLL',payload:{direction:'down',amount:0.7}});
});

test('maps supported navigation commands and rejects ambiguous commands',()=>{
 assert.deepEqual(planPhoneCommand('go back'),{actionType:'BACK',payload:{}});
 assert.deepEqual(planPhoneCommand('home'),{actionType:'HOME',payload:{}});
 assert.deepEqual(planPhoneCommand('recent apps'),{actionType:'RECENT',payload:{}});
 assert.equal(planPhoneCommand('open my messages'),null);
});
