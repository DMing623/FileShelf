// 标签与分类编辑对话框:同一文件可有多个标签、可属于多个分类(只存元数据,文件本体只有一份)
import { api, h, icon, modal, toast, tagColor } from './util.js';
import { store, refreshMeta, colTree } from './store.js';

export async function tagDialog(items, onDone) {
  // items: [{root,path,name,tags:[ids],cols:[ids]}]
  await refreshMeta('all');
  const single = items.length === 1;
  const curTags = new Set(single ? items[0].tags || [] : []);
  const chosenNames = new Set([...curTags].map(id => store.tags.find(t => t.id === id)?.name).filter(Boolean));
  const chosenCols = new Set(single ? items[0].cols || [] : []);
  const chipBox = h('div', { class: 'row wrap', style: { margin: '6px 0' } });
  const dl = h('datalist', { id: 'taglist' }, store.tags.map(t => h('option', { value: t.name })));
  const inp = h('input', { class: 'input', list: 'taglist', placeholder: '输入标签后回车(支持新建)', onkeydown: (e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag(); } } });
  function addTag() { const v = inp.value.trim().replace(/^#/, ''); if (v) { chosenNames.add(v); inp.value = ''; draw(); } }
  function draw() {
    chipBox.replaceChildren(...[...chosenNames].map(n => h('span', { class: 'chip', style: { background: tagColor(n, store.tags.find(t => t.name.toLowerCase() === n.toLowerCase())?.color) } }, n,
      h('span', { style: { cursor: 'pointer', marginLeft: '2px' }, onclick: () => { chosenNames.delete(n); draw(); } }, '×'))));
    if (!chosenNames.size) chipBox.append(h('span', { class: 'muted' }, single ? '还没有标签' : '将添加到所有选中项'));
  }
  const colBox = h('div', { style: { maxHeight: '220px', overflow: 'auto', border: '1px solid var(--line)', borderRadius: '10px', padding: '6px' } });
  function drawCols() {
    colBox.replaceChildren();
    const walk = (pid, depth) => colTree(pid).forEach(c => {
      colBox.append(h('label', { class: 'row', style: { padding: '4px 6px', paddingLeft: 6 + depth * 18 + 'px', cursor: 'pointer' } },
        h('input', { type: 'checkbox', checked: chosenCols.has(c.id), onchange: (e) => { e.target.checked ? chosenCols.add(c.id) : chosenCols.delete(c.id); } }), icon('folder', 16), c.name));
      walk(c.id, depth + 1);
    });
    walk(null, 0);
    if (!store.cols.length) colBox.append(h('div', { class: 'muted', style: { padding: '8px' } }, '还没有分类,在下方新建一个'));
  }
  const newCol = h('input', { class: 'input', placeholder: '新建分类名称' });
  const parentSel = h('select', { class: 'input', style: { maxWidth: '150px' } }, h('option', { value: '' }, '顶级'), store.cols.map(c => h('option', { value: c.id }, c.name)));
  const body = h('div', {},
    items.length > 1 ? h('p', { class: 'muted' }, `已选 ${items.length} 项:添加的标签/分类将追加到每一项。`) : h('p', { class: 'muted ellipsis' }, items[0].name),
    h('label', { class: 'lbl' }, '标签'), inp, dl, chipBox,
    h('label', { class: 'lbl' }, '分类(虚拟文件夹,可多选)'), colBox,
    h('div', { class: 'row', style: { marginTop: '8px' } }, newCol, parentSel, h('button', { class: 'btn', onclick: async () => {
      const name = newCol.value.trim(); if (!name) return;
      try { const r = await api('/collections', { method: 'POST', body: { name, parent_id: parentSel.value ? +parentSel.value : null } }); await refreshMeta('all'); chosenCols.add(r.id); newCol.value = ''; drawCols(); } catch (e) { toast(e.message, 'err'); }
    } }, '新建')));
  draw(); drawCols();
  modal({ title: single ? '标签与分类' : '批量标签与分类', body, actions: [{ label: '取消' }, { label: '保存', primary: true, onclick: async () => {
    addTag();
    try {
      const refs = items.map(i => ({ root: i.root, path: i.path }));
      if (single) await api('/items/bulk', { method: 'POST', body: { items: refs, set_tags: [...chosenNames], set_collections: [...chosenCols] } });
      else await api('/items/bulk', { method: 'POST', body: { items: refs, add_tags: [...chosenNames], add_collections: [...chosenCols] } });
      toast('已保存', 'ok'); onDone && onDone();
    } catch (e) { toast(e.message, 'err'); return false; }
  } }] });
}
