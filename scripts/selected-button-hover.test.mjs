import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// 選中的切換按鈕（深色底、白字）滑過時不可換成通用 .outline 的淺色底，否則文字看不清楚。
const css=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8').replace(/\/\*[\s\S]*?\*\//g,'');
const rules=text=>[...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m=>({selector:m[1].trim().replace(/\s+/g,' '),body:m[2]}));
// 這裡用到的選擇器只有類別、屬性與虛擬類別：:is() 取一個、:not() 計入括號內的一個。
const weight=selector=>(selector.replace(/:is\([^)]*\)/g,'.x').replace(/:not\(([^)]*)\)/g,'$1').match(/\.[\w-]+|\[[^\]]+\]|:[\w-]+/g)||[]).length;
const background=body=>body.match(/background(?:-color)?:\s*([^;]+)/)?.[1].trim();

test('selected toggle buttons keep their dark background while hovered',()=>{
  const generic=rules(css('interface-theme.css')).find(r=>r.selector.includes('.outline:not(:disabled):hover'));
  assert.ok(generic,'generic outline hover rule');const base=weight('.outline:not(:disabled):hover');
  const cases=[['construction-monitor.css','.roster-item-chips [aria-pressed="true"]','.roster-item-chips'],['construction-monitor.css','.v2-gantt-toolbar [aria-pressed="true"]','.v2-gantt-toolbar'],
    ['construction-monitor.css','.drawing-overview-filter [aria-pressed="true"]','.drawing-overview-filter'],['inventory-storage.css','.storage-view .is-on','.storage-view']];
  for(const [file,selected,scope] of cases){
    const list=rules(css(file)),on=list.find(r=>r.selector===selected);assert.ok(on,selected);assert.match(on.body,/(?<!-)color:\s*#fff/,selected+' uses white text');
    const hover=list.find(r=>r.selector.includes(scope)&&/\.outline(?:\[aria-pressed="true"\]|\.is-on):not\(:disabled\):hover$/.test(r.selector));
    assert.ok(hover,scope+' has a hover rule for the selected state');assert.ok(weight(hover.selector)>base,scope+' wins over the generic hover rule');
    assert.equal(background(hover.body),background(on.body),scope+' keeps the selected background');
  }
});
