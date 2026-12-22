import test from 'node:test';
import assert from 'node:assert/strict';
import { memberScript } from '../carrier/member.mjs';

const script = () => memberScript({ id: 'usr_' + 'a'.repeat(32), role: 'member' }, 'c'.repeat(43), { owner: false, sharedAccess: true, terminal: false }).toString();

test('the member page keeps the workspace picker usable and only hides adding', () => {
  const source = script();
  assert.ok(source.includes('const HIDE=/(添加工作区|Add workspace)/'), 'the add-workspace control stays hidden');
  assert.ok(source.includes("text!=='选择工作区'"), 'the picker trigger is never treated as a chip');
  assert.ok(source.includes('items.length>1'), 'several projects keep the picker open');
  assert.ok(source.includes("root.classList.remove('lan-member-autoselect')"), 'the open picker stays visible');
});

test('the picker is settled once so later page updates never reopen or close it', () => {
  const source = script();
  assert.ok(source.includes('let busy=false,settled=false'));
  assert.ok(source.includes('if(busy||settled||window.__DSH_LAN_ADMIN_PREVIEW__)return'));
  assert.ok(source.includes('settled=true'));
});

test('a single project is still picked without showing the menu', () => {
  const source = script();
  assert.ok(source.includes('items.length===1&&!window.__DSH_LAN_ADMIN_PREVIEW__)'));
  assert.ok(source.includes('press(items[0])'));
});
