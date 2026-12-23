import test from 'node:test';
import assert from 'node:assert/strict';
import { clientModulesOfBundle, clientModulesOfUrl, isMemberClientModule, neutralClientBundle, neutralClientRegistration } from '../carrier/member-client-modules.mjs';
import { memberClientGraph } from '../carrier/member-boot.mjs';

test('a member keeps the official modules and this service own modules', () => {
  assert.equal(isMemberClientModule('@deepseek-ai/dsh-client-ui-chat'), true);
  assert.equal(isMemberClientModule('@sunbigfly/dsh-multi-user-service'), true);
  assert.equal(isMemberClientModule('@sunbigfly/dsh-multi-user-service/member-client'), true);
  // A third-party plugin's client module is not a member module.
  for (const id of ['dsh-dudu', 'dsh-mcp-connector', 'dshmarket', '@kadaliao/dsh-images', '@wenbin_wb/dsh-bridge', 'dsh-openviking-manager']) {
    assert.equal(isMemberClientModule(id), false, id);
  }
  assert.equal(isMemberClientModule(''), false);
  assert.equal(isMemberClientModule(undefined), false);
});

test('the member graph leaves out third-party client modules', () => {
  const graph = {
    entries: [
      { id: '@deepseek-ai/dsh-client-ui-chat' },
      { id: 'dsh-dudu' },
      { id: '@sunbigfly/dsh-multi-user-service' },
    ],
    batches: [{ phase: 'application', url: 'plugins/??x', rev: '1', entries: ['@deepseek-ai/dsh-client-ui-chat', 'dsh-dudu'] }],
  };
  const member = memberClientGraph(graph, false);
  assert.deepEqual(member.entries.map(entry => entry.id), ['@deepseek-ai/dsh-client-ui-chat', '@sunbigfly/dsh-multi-user-service']);
  assert.deepEqual(member.batches[0].entries, ['@deepseek-ai/dsh-client-ui-chat']);
  // The owner keeps the whole graph.
  assert.equal(memberClientGraph(graph, true), graph);
});

test('a bundle that carries only third-party modules is emptied', () => {
  const source = 'window.__ModuleLoader__.load({id: \'dsh-dudu\',factory(require){ return {a:1}; }});\n';
  const out = neutralClientBundle(source, isMemberClientModule);
  assert.equal(out.includes('dsh-dudu'), true, 'the module keeps its identity');
  assert.equal(out.includes('a:1'), false, 'no code of the module survives');
  assert.deepEqual(clientModulesOfBundle(out), ['dsh-dudu']);
});

test('the official modules in a mixed bundle survive', () => {
  const source = 'window.__ModuleLoader__.load({id: \'@deepseek-ai/dsh-client-ui-chat\',factory(require){ return {a:1}; }});\n'
    + 'window.__ModuleLoader__.load({id: \'dsh-dudu\',factory(require){ return {b:2}; }});\n';
  const out = neutralClientBundle(source, isMemberClientModule);
  assert.equal(out.includes('a:1'), true);
  assert.equal(out.includes('b:2'), false);
  assert.deepEqual(clientModulesOfBundle(out).sort(), ['@deepseek-ai/dsh-client-ui-chat', 'dsh-dudu']);
});

test('the bundle URL names the modules it addresses', () => {
  assert.deepEqual(clientModulesOfUrl('plugins/??dsh-dudu/client.js&rev=abc'), ['dsh-dudu']);
  assert.deepEqual(clientModulesOfUrl('plugins/??@sunbigfly/dsh-multi-user-service/client.js&rev=abc'), ['@sunbigfly/dsh-multi-user-service']);
  assert.deepEqual(clientModulesOfUrl('plugins/??@deepseek-ai/a/client.js,dsh-dudu/client.js&rev=abc'), ['@deepseek-ai/a', 'dsh-dudu']);
  assert.deepEqual(clientModulesOfUrl('plugins/dsh-dudu/client.js?rev=abc'), []);
});

test('the neutral registration registers nothing', () => {
  const registration = neutralClientRegistration('dsh-dudu');
  assert.match(registration, /window\.__ModuleLoader__\.load/);
  assert.match(registration, /dsh-dudu/);
  assert.match(registration, /factory\(\)\{return \{\}\}/);
});

test('a third-party registration is removed whole, not only its header', () => {
  const source = 'window.__ModuleLoader__.load({id: \'@deepseek-ai/dsh-client-ui-chat\',factory(require){ return {official:1}; }});\n;\n\n'
    + 'window.__ModuleLoader__.load({id: \'dsh-dudu\',factory(require){ const secret = {thirdParty:1}; return secret; }});\n;\n\n'
    + 'window.__ModuleLoader__.load({id: \'@sunbigfly/dsh-multi-user-service\',factory(require){ return {own:1}; }});\n;\n\n';
  const out = neutralClientBundle(source, isMemberClientModule);
  assert.equal(out.includes('official:1'), true, 'the official module keeps its code');
  assert.equal(out.includes('own:1'), true, 'this service module keeps its code');
  assert.equal(out.includes('thirdParty:1'), false, 'no code of the third-party module survives');
  assert.equal(out.includes('dsh-dudu'), true, 'the module keeps its identity');
  assert.ok(out.length < source.length);
});

test('a bundle whose only module is third-party becomes one empty registration', () => {
  const source = 'window.__ModuleLoader__.load({id: \'dsh-dudu\',factory(require){ return {a:1}; }});';
  const out = neutralClientBundle(source, isMemberClientModule);
  assert.ok(out.length < 120, 'the bundle is emptied');
  assert.equal(out.includes('a:1'), false);
  assert.match(out, /window\.__ModuleLoader__\.load/);
});
