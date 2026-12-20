(function (global) {
  'use strict';
  const SOURCE_TYPES = new Set(['table', 'code', 'math', 'music', 'mermaid', 'markdown']);
  const MEDIA_TYPES = new Set(['image', 'audio', 'video', 'logo']);
  const VISUAL_TYPES = new Set(['button', 'icon', 'logo', 'image']);
  const STYLES = ['p', 'h1', 'h2', 'h3', 'blockquote', 'ul', 'ol'];
  const TYPES = [
    ['paragraph', 'notes', '文字'], ['card', 'view_agenda', '卡片'],
    ['image', 'image', '圖片'], ['audio', 'audiotrack', '音訊'], ['video', 'videocam', '影片'],
    ['button', 'smart_button', '按鈕'], ['icon', 'emoji_symbols', '圖示／符號'], ['logo', 'branding_watermark', '標誌圖片'],
    ['table', 'table_chart', '表格'], ['code', 'code', '程式碼'], ['math', 'functions', '數學'],
    ['music', 'music_note', '樂譜'], ['mermaid', 'account_tree', '流程圖'], ['markdown', 'description', 'Markdown']
  ];
  function create({ baseline, getDraft, mutate, active, notify = () => {}, uploadMedia }) {
    const doc = global.document;
    const root = baseline.nodes.get(baseline.root)?.element || baseline.root?.element || baseline.root;
    let running = false, flushing = false, composing = false, selected = null, range = null;
    let ui, toolbar, tools, menu, dialog, hold, drag, sourceDraft, suppressClick = false;
    const records = new Map(), cleanups = [], listeners = [];
    const enabled = () => running && active();
    const rich = () => global.SiteEditorRich;
    function listen(element, name, handler, options) {
      element.addEventListener(name, handler, options);
      listeners.push(() => element.removeEventListener(name, handler, options));
    }
    function element(tag, className, text) {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }
    function button(parent, icon, label, action) {
      const node = element('button');
      node.type = 'button'; node.title = label; node.setAttribute('aria-label', label);
      const glyph = element('span', 'material-icons', icon); glyph.setAttribute('aria-hidden', 'true');
      node.append(glyph); node.addEventListener('click', () => { if (enabled()) action(); });
      parent.append(node); return node;
    }
    function position(node, rect, below = false) {
      if (!node || !rect) return;
      const width = Math.min(node.offsetWidth || 320, Math.max(0, global.innerWidth - 16));
      node.style.maxWidth = 'calc(100vw - 16px)';
      node.style.left = `${Math.max(8, Math.min(rect.left, global.innerWidth - width - 8))}px`;
      // Keep the floating panel clear of the fixed bottom nav (#109 工作包6).
      const navHeight = document.querySelector('.bottom-nav')?.offsetHeight || 0;
      node.style.top = `${Math.max(8, Math.min(below ? rect.bottom + 8 : rect.top - (node.offsetHeight || 44) - 8,
        global.innerHeight - navHeight - (node.offsetHeight || 44) - 8))}px`;
    }
    function floating(node) {
      node.style.position = 'fixed'; node.style.zIndex = '10060'; node.hidden = true;
      return node;
    }
    function isVisible(node) {
      return node?.isConnected && !node.closest('[hidden],[data-site-editor-deleted]');
    }
    function component(target) {
      if (!target || !root?.contains(target)) return null;
      const added = target.closest('[data-site-editor-block]');
      if (added && root.contains(added)) {
        const block = getDraft().blocks.find(item => item.id === added.dataset.siteEditorBlock);
        if (block) return { id: block.id, element: added, parent: block.parent, added: true, movable: true, deletable: true };
      }
      let current = target.nodeType === 1 ? target : target.parentElement;
      while (current && root.contains(current)) {
        for (const [id, item] of baseline.nodes) {
          if (item.element === current && (baseline.components?.has(id)
            || /^(MAIN|SECTION|DIV|ARTICLE|P|H[1-6]|BLOCKQUOTE|UL|OL|LI|FIGURE|IMG|AUDIO|VIDEO|PRE|TABLE)$/.test(current.tagName))) {
            return { ...item, id, added: false };
          }
        }
        current = current.parentElement;
      }
      return null;
    }
    function selectedNow() {
      if (!selected) return null;
      if (!selected.added) {
        const item = baseline.nodes.get(selected.id);
        return item && isVisible(item.element) ? { ...item, id: selected.id, added: false } : null;
      }
      const node = Array.from(root.querySelectorAll('[data-site-editor-block]'))
        .find(item => item.dataset.siteEditorBlock === selected.id);
      return node ? component(node) : null;
    }
    function select(item) {
      selected?.element.classList.remove('site-editor-selected');
      selected = item;
      if (!item) { if (tools) tools.hidden = true; return; }
      item.element.classList.add('site-editor-selected');
      tools.hidden = false; position(tools, item.element.getBoundingClientRect(), true);
      for (const node of tools.querySelectorAll('[data-move]')) node.disabled = !item.movable || !item.parent;
      tools.querySelector('[data-delete]').disabled = !item.deletable || !item.parent;
      const block = item.added && getDraft().blocks.find(value => value.id === item.id);
      tools.querySelector('[data-source]').hidden = !block || !SOURCE_TYPES.has(block.type);
      tools.querySelector('[data-media]').hidden = !block || !MEDIA_TYPES.has(block.type);
      tools.querySelector('[data-properties]').hidden = item.added ? !block || !VISUAL_TYPES.has(block.type) : !baseline.components?.has(item.id);
    }
    function recordFor(node) {
      if (!node) return null;
      const target = node.nodeType === 1 ? node : node.parentElement;
      return Array.from(records.values()).find(record => record.element === target || record.element.contains(target)) || null;
    }
    function snapshot(record) {
      const text = record.element.innerText === undefined ? record.element.textContent : record.element.innerText;
      const value = { text: text.replace(/\r\n?/g, '\n') };
      if (record.field !== 'title' && rich()?.readRuns) {
        value.rich = rich().readRuns(record.element);
        value.text = value.rich.map(run => run.text).join('');
      }
      if (record.style) value.style = record.style;
      if (record.layout) value.layout = record.layout;
      return value;
    }
    function flush() {
      if (flushing) return true;
      if (composing) { notify('請先完成輸入法選字，再儲存。'); return false; }
      const changes = [];
      for (const record of records.values()) {
        if (!record.dirty) continue;
        let value;
        try { value = snapshot(record); }
        catch (error) { notify(error.message || '文字格式無法儲存。'); return false; }
        if (value.text.length > (record.field === 'title' ? 300 : 12000)) {
          notify('文字過長，請縮短後再儲存。'); return false;
        }
        changes.push({ record, value });
      }
      const source = sourceDraft?.dirty ? { ...sourceDraft } : null;
      if (source?.body.length > 12000) { notify('內容過長。'); return false; }
      if (!changes.length && !source) return true;
      if (!active()) return false;
      const apply = draft => {
        if (source) {
          const block = draft.blocks.find(item => item.id === source.id);
          if (block) {
            block.body = source.body;
            if (block.type === 'code') block.language = source.language;
          }
        }
        for (const { record, value } of changes) {
          if (record.block) {
            const block = draft.blocks.find(item => item.id === record.block);
            if (!block) continue;
            block[record.field] = value.text;
            if (record.field === 'body') {
              if (value.rich) block.rich = value.rich;
              if (value.style) block.style = value.style;
              if (value.layout) block.layout = value.layout;
            }
          } else {
            draft.patches[record.id] = { ...draft.patches[record.id], ...value };
          }
        }
      };
      try {
        const candidate = JSON.parse(JSON.stringify(getDraft()));
        apply(candidate); global.SiteEditorModel.normalize(candidate);
      } catch (error) { notify(error.message || '內容無法儲存。'); return false; }
      const selectedId = selected?.id;
      const restoreDirty = () => {
        for (const { record } of changes) {
          record.dirty = true;
          const current = records.get(record.id); if (current) current.dirty = true;
        }
        if (source) {
          if (sourceDraft?.id === source.id) sourceDraft.dirty = true;
          else sourceDraft = { ...source, dirty: true };
        }
      };
      flushing = true;
      try {
        for (const { record } of changes) record.dirty = false;
        if (source) sourceDraft.dirty = false;
        if (mutate(() => apply(getDraft())) === false) { restoreDirty(); return false; }
      } catch (error) {
        restoreDirty(); notify(error.message || '內容無法儲存。'); return false;
      } finally { flushing = false; }
      if (selectedId && enabled()) reselect(selectedId);
      return true;
    }
    function commit(action) {
      if (!enabled() || !flush()) return false;
      try { return mutate(() => action(getDraft())) !== false; }
      catch (error) { notify(error.message || '修改無法套用。'); return false; }
    }
    function editable(node, key, details, ownedNode) {
      if (records.has(key) || node.closest('[hidden],[data-site-editor-deleted]')) return;
      const attrs = ['contenteditable', 'role', 'aria-label', 'aria-multiline', 'tabindex', 'spellcheck'];
      const previous = attrs.map(name => [name, node.getAttribute(name)]);
      const hadClass = node.classList.contains('site-editor-editable');
      node.classList.add('site-editor-editable');
      node.setAttribute('contenteditable', 'true'); node.setAttribute('role', 'textbox');
      node.setAttribute('aria-label', details.field === 'title' ? '編輯標題' : '編輯文字');
      node.setAttribute('aria-multiline', 'true'); node.setAttribute('tabindex', '0');
      node.setAttribute('spellcheck', 'true');
      records.set(key, { ...details, id: key, element: node, dirty: false });
      cleanups.push(() => {
        if (ownedNode) {
          if (node.parentNode) node.replaceWith(ownedNode);
        } else {
          for (const [name, value] of previous) {
            if (value === null) node.removeAttribute(name); else node.setAttribute(name, value);
          }
          if (!hadClass) node.classList.remove('site-editor-editable');
        }
      });
    }
    function wrap() {
      const rendered = new Map(Array.from(root.querySelectorAll('[data-site-editor-text]'))
        .map(node => [node.dataset.siteEditorText, node]));
      for (const [id, text] of baseline.texts) {
        if (baseline.PROTECTED && text.element.closest(baseline.PROTECTED)) continue;
        if (rendered.has(id) && rendered.get(id).parentNode === text.element) {
          editable(rendered.get(id), id, { style: getDraft().patches[id]?.style, layout: getDraft().patches[id]?.layout });
        } else if (text.node.parentNode === text.element && root.contains(text.element)
          && !text.element.closest('[contenteditable],.material-icons,[aria-hidden="true"]')
          && !(baseline.PROTECTED && text.element.closest(baseline.PROTECTED))
          && !text.element.closest('script,style,form,button:not([data-site-editor-static="true"]),input,textarea,select,[data-site-editor-protected]')) {
          const wrapper = element('span'); wrapper.dataset.siteEditorText = id;
          wrapper.textContent = text.node.nodeValue; text.node.replaceWith(wrapper);
          editable(wrapper, id, { style: getDraft().patches[id]?.style, layout: getDraft().patches[id]?.layout }, text.node);
        }
      }
      for (const node of root.querySelectorAll('[data-site-editor-block]')) {
        const block = getDraft().blocks.find(item => item.id === node.dataset.siteEditorBlock);
        if (!block) continue;
        for (const field of node.querySelectorAll('[data-site-editor-field]')) {
          const name = field.dataset.siteEditorField;
          if (!['body', 'title'].includes(name) || (name === 'body' && SOURCE_TYPES.has(block.type))) continue;
          editable(field, `${block.id}:${name}`, { block: block.id, field: name, style: block.style, layout: block.layout });
        }
        const oldTab = node.getAttribute('tabindex'); node.setAttribute('tabindex', '0');
        cleanups.push(() => { if (oldTab === null) node.removeAttribute('tabindex'); else node.setAttribute('tabindex', oldTab); });
      }
      for (const item of baseline.nodes.values()) {
        if (!/^(IMG|VIDEO|AUDIO|TABLE|PRE)$/.test(item.element.tagName)
          && !Array.from(baseline.components?.values() || []).some(visual => visual.element === item.element)) continue;
        const node = item.element, oldTab = node.getAttribute('tabindex'); node.setAttribute('tabindex', '0');
        cleanups.push(() => { if (oldTab === null) node.removeAttribute('tabindex'); else node.setAttribute('tabindex', oldTab); });
      }
    }
    function siblingIds(parentId) {
      const parent = baseline.parents.get(parentId);
      if (!parent) return [];
      const ids = [];
      for (const child of parent.element.children) {
        const blockId = child.dataset.siteEditorBlock;
        if (blockId && getDraft().blocks.some(block => block.id === blockId && block.parent === parentId)) ids.push(blockId);
        else for (const id of parent.ids) {
          if (baseline.nodes.get(id)?.element === child) { ids.push(id); break; }
        }
      }
      return ids;
    }
    function orderDraft(draft, parentId, ids) {
      draft.orders[parentId] = ids;
      // Keep explicit anchors as well, so added blocks remain placed with older renderers.
      for (let index = 0; index < ids.length; index += 1) {
        const block = draft.blocks.find(item => item.id === ids[index]);
        if (block) block.before = ids[index + 1] || '';
      }
    }
    function move(direction, targetId) {
      const item = selectedNow();
      if (!item?.movable || !item.parent) return;
      const ids = siblingIds(item.parent), from = ids.indexOf(item.id);
      const to = targetId ? ids.indexOf(targetId) : from + direction;
      if (from < 0 || to < 0 || to >= ids.length || from === to) return;
      ids.splice(from, 1); ids.splice(to, 0, item.id);
      if (!commit(draft => orderDraft(draft, item.parent, ids))) return;
      reselect(item.id, true); notify('已調整同一容器內的順序。');
    }
    function reselect(id, focus = false) {
      let node = baseline.nodes.get(id)?.element;
      if (!node) node = Array.from(root.querySelectorAll('[data-site-editor-block]')).find(value => value.dataset.siteEditorBlock === id);
      if (node) {
        select(component(node));
        if (focus) (node.querySelector('[contenteditable="true"]') || node).focus({ preventScroll: true });
      }
    }
    function removeSelected() {
      const item = selectedNow();
      if (!item?.deletable || !item.parent || composing) return false;
      const ids = siblingIds(item.parent).filter(id => id !== item.id);
      if (!commit(draft => {
        if (item.added) draft.blocks = draft.blocks.filter(block => block.id !== item.id);
        else draft.patches[item.id] = { ...draft.patches[item.id], deleted: true };
        orderDraft(draft, item.parent, ids);
      })) return false;
      select(null); if (ids.length) reselect(ids[0], true);
      return true;
    }
    function emptyComponent(item) {
      if (!item?.deletable || !item.parent
        || item.element.querySelector('img,audio,video,iframe,canvas,svg,input,button,select,textarea,form,'
          + '[aria-live],[role="status"],[data-managed-news],[data-site-editor-protected]')) return false;
      const walker = doc.createTreeWalker(item.element, global.NodeFilter.SHOW_TEXT);
      let text;
      while ((text = walker.nextNode())) {
        if (!text.nodeValue.replace(/[\s\u200b]/g, '')
          || text.parentElement.closest('[hidden],[data-site-editor-deleted],[aria-hidden="true"],.material-icons')) continue;
        let ancestor = text.parentElement, visible = true;
        while (ancestor && item.element.contains(ancestor)) {
          const style = global.getComputedStyle(ancestor);
          if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') { visible = false; break; }
          ancestor = ancestor.parentElement;
        }
        if (visible) return false;
      }
      return true;
    }
    function emptyDeletionTarget(item) {
      if (!emptyComponent(item)) return null;
      const isCard = node => node.tagName === 'ARTICLE'
        || (node.tagName === 'DIV' && node.matches('.card,.detail-card,.info-card,.service-card,.news-card'));
      if (item.added || isCard(item.element)) return item;
      let ancestor = item.element.parentElement;
      while (ancestor && ancestor !== root && !/^(MAIN|SECTION)$/.test(ancestor.tagName)) {
        if (isCard(ancestor)) {
          const entry = Array.from(baseline.nodes).find(([, value]) => value.element === ancestor);
          const card = entry && { ...entry[1], id: entry[0], added: false };
          return emptyComponent(card) ? card : item;
        }
        ancestor = ancestor.parentElement;
      }
      return item;
    }
    function insert(type, url = '') {
      const item = selectedNow();
      let parent = item?.parent || baseline.root;
      if (!/^(MAIN|DIV|SECTION|ARTICLE)$/.test(baseline.parents.get(parent)?.element.tagName || '')) {
        let ancestor = baseline.nodes.get(parent);
        while (ancestor && !/^(MAIN|DIV|SECTION|ARTICLE)$/.test(ancestor.element.tagName)) {
          parent = ancestor.parent; ancestor = baseline.nodes.get(parent);
        }
      }
      if (!baseline.parents.has(parent)) { notify('此位置不能新增區塊。'); return false; }
      const id = `block-${global.crypto.randomUUID()}`, ids = siblingIds(parent);
      const index = item && ids.includes(item.id) ? ids.indexOf(item.id) + 1 : ids.length;
      ids.splice(index, 0, id);
      const body = type === 'table' ? '欄位 1\t欄位 2\n內容\t內容' : '';
      const block = { id, parent, before: ids[index + 1] || '', type, title: '', body, url, label: '' };
      if (!commit(draft => { draft.blocks.push(block); orderDraft(draft, parent, ids); })) return false;
      menu.hidden = true; reselect(id, true);
      if (SOURCE_TYPES.has(type)) sourceEditor();
      else if (VISUAL_TYPES.has(type) && !MEDIA_TYPES.has(type)) componentEditor();
      return true;
    }
    function savedSelection() {
      const selection = global.getSelection();
      if (selection?.rangeCount && recordFor(selection.anchorNode) === recordFor(selection.focusNode)
        && recordFor(selection.anchorNode)) range = selection.getRangeAt(0).cloneRange();
    }
    function restoreSelection() {
      if (!range || !range.commonAncestorContainer.isConnected) return null;
      const record = recordFor(range.commonAncestorContainer);
      if (!record) return null;
      record.element.focus({ preventScroll: true });
      const selection = global.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      return record;
    }
    function format(command, value) {
      const record = restoreSelection();
      if (!record || composing || record.field === 'title') return;
      if (command === 'createLink') {
        const url = global.prompt('連結網址（https、站內路徑、mailto 或 tel）', 'https://');
        if (!url) return;
        value = global.SiteEditorModel.safeURL(url);
        if (!value) { notify('網址不安全或格式錯誤。'); return; }
        restoreSelection();
      }
      doc.execCommand(command, false, value);
      record.dirty = true; savedSelection(); updateSelection();
    }
    function setLayout(key, value) {
      const record = restoreSelection();
      if (!record || composing || record.field === 'title') return;
      const next = { ...record.layout };
      if (value === null || value === '') delete next[key]; else next[key] = value;
      try { rich().applyLayout(record.element, next); } catch (error) { notify(error.message); return; }
      record.layout = next; record.dirty = true; savedSelection(); updateSelection();
    }
    function indentBy(step) {
      const record = restoreSelection();
      if (!record || composing || record.field === 'title') return;
      const anchor = global.getSelection()?.anchorNode;
      const inItem = (anchor?.nodeType === 1 ? anchor : anchor?.parentElement)?.closest('li');
      if (inItem && record.element.contains(inItem)) {
        doc.execCommand(step > 0 ? 'indent' : 'outdent'); record.dirty = true; savedSelection(); updateSelection(); return;
      }
      setLayout('indent', Math.max(0, Math.min(global.SiteEditorModel.MAX_INDENT, (record.layout?.indent || 0) + step)) || null);
    }
    function countText(record) {
      const text = (record.element.innerText ?? record.element.textContent).replace(/\s+/g, ' ').trim();
      const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
      const words = (text.replace(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g, ' ').match(/\S+/g) || []).length;
      return { chars: text.replace(/\s/g, '').length, words: cjk + words };
    }
    function findReplace() {
      const record = restoreSelection() || selectedRecord();
      if (!record || record.field === 'title') return;
      const pane = makeDialog('尋找與取代（僅限目前這段文字）');
      const find = element('input'); find.setAttribute('aria-label', '尋找'); find.placeholder = '尋找';
      const replace = element('input'); replace.setAttribute('aria-label', '取代為'); replace.placeholder = '取代為';
      const status = element('p', '', ''); status.setAttribute('role', 'status');
      pane.append(find, replace, status);
      const block = record.element.closest('[data-site-editor-field]')
        || record.element.closest('p,h1,h2,h3,h4,h5,h6,li,td,th,blockquote,pre,figcaption')
        || record.element;
      const groups = () => {
        const found = [];
        let current = [];
        const boundary = () => {
          if (current.length) found.push(current);
          current = [];
        };
        const visit = node => {
          if (node.nodeType === 3) {
            const owner = recordFor(node);
            if (owner) current.push({ node, owner });
            else boundary();
            return;
          }
          if (node.nodeType !== 1) return;
          const isRecord = Array.from(records.values()).some(item => item.element === node);
          if (!isRecord && baseline.PROTECTED && node.matches(baseline.PROTECTED)) {
            boundary();
            return;
          }
          Array.from(node.childNodes).forEach(visit);
        };
        visit(block);
        boundary();
        return found.map(nodes => {
          let text = '';
          const segments = nodes.map(({ node, owner }) => {
            const segment = { node, owner, start: text.length, end: text.length + node.nodeValue.length };
            text += node.nodeValue;
            return segment;
          });
          return { text, segments };
        });
      };
      const search = () => {
        const matches = [];
        if (find.value) groups().forEach(group => {
          let from = 0, index;
          while ((index = group.text.indexOf(find.value, from)) !== -1) {
            matches.push({ ...group, start: index, end: index + find.value.length });
            from = index + find.value.length;
          }
        });
        return { matches };
      };
      const total = () => search().matches.length;
      find.addEventListener('input', () => { status.textContent = find.value ? `找到 ${total()} 處` : ''; });
      button(pane, 'find_replace', '全部取代', () => {
        if (!find.value) return;
        const { matches } = search();
        const affected = new Set();
        for (const match of matches.reverse()) {
          const touched = match.segments.filter(segment => segment.start < match.end && segment.end > match.start);
          if (!touched.length) continue;
          touched.forEach(segment => affected.add(segment.owner));
          const first = touched[0], last = touched[touched.length - 1];
          const firstOffset = match.start - first.start;
          const lastOffset = match.end - last.start;
          if (first === last) {
            first.node.nodeValue = first.node.nodeValue.slice(0, firstOffset)
              + replace.value + first.node.nodeValue.slice(lastOffset);
          } else {
            first.node.nodeValue = first.node.nodeValue.slice(0, firstOffset) + replace.value;
            touched.slice(1, -1).forEach(segment => { segment.node.nodeValue = ''; });
            last.node.nodeValue = last.node.nodeValue.slice(lastOffset);
          }
        }
        const count = matches.length;
        if (count) affected.forEach(item => { item.dirty = true; });
        status.textContent = `已取代 ${count} 處；離開文字時儲存。`;
      });
      find.focus();
    }
    function selectedRecord() {
      const item = selectedNow();
      return item && Array.from(records.values()).find(record => record.element === item.element || record.element.contains(item.element)) || null;
    }
    function updateSelection() {
      if (!enabled() || composing) return;
      const selection = global.getSelection(), anchored = recordFor(selection?.anchorNode);
      const record = anchored || recordFor(doc.activeElement);
      if (!record || (anchored && anchored !== recordFor(selection.focusNode)) || record.field === 'title') {
        toolbar.hidden = true; return;
      }
      let rect;
      if (anchored && selection.rangeCount) {
        savedSelection(); rect = selection.getRangeAt(0).getBoundingClientRect();
      } else {
        range = doc.createRange(); range.selectNodeContents(record.element); range.collapse(true);
      }
      toolbar.hidden = false;
      toolbar.querySelector('select[aria-label="段落樣式"]').value = record.style || 'p';
      const counts = countText(record);
      toolbar.querySelector('[data-count]').textContent = `${counts.words} 字詞／${counts.chars} 字元`;
      position(toolbar, rect && (rect.width || rect.height) ? rect : record.element.getBoundingClientRect());
    }
    function closeDialog() {
      dialog?.remove(); dialog = null; sourceDraft = null; composing = false;
      if (selected) reselect(selected.id, true);
    }
    function makeDialog(title) {
      dialog?.remove();
      dialog = floating(element('section', 'site-editor-inline-ui site-editor-insert-menu'));
      dialog.hidden = false; dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-label', title);
      dialog.style.maxHeight = '80vh'; dialog.style.overflow = 'auto';
      dialog.append(element('h3', '', title)); ui.append(dialog);
      dialog.addEventListener('compositionstart', () => { composing = true; });
      dialog.addEventListener('compositionend', () => { composing = false; });
      button(dialog, 'close', '關閉', closeDialog);
      position(dialog, selectedNow()?.element.getBoundingClientRect() || { left: 16, top: 70, bottom: 70 }, true);
      return dialog;
    }
    function sourceEditor() {
      if (!flush()) return;
      const item = selectedNow(), block = item?.added && getDraft().blocks.find(value => value.id === item.id);
      if (!block || !SOURCE_TYPES.has(block.type)) return;
      const pane = makeDialog(block.type === 'table' ? '編輯表格（Tab 分欄、換行分列；< 併入左格、^ 併入上格）' : '編輯原始碼');
      const label = element('label', '', '原始內容');
      const input = element('textarea'); input.value = block.body; input.maxLength = 12000;
      input.setAttribute('aria-label', '原始內容'); input.rows = 9; label.append(input); pane.append(label);
      if (block.type === 'table') {
        // Grid tools edit the tab/newline source in the textarea so both views stay in sync.
        const grid = element('div', 'site-editor-grid'); pane.append(grid);
        const read = () => input.value.split('\n').map(line => line.split('\t'));
        const write = rows => {
          const width = Math.max(1, ...rows.map(row => row.length));
          const text = rows.map(row => Array.from({ length: width }, (_, index) => row[index] ?? '').join('\t')).join('\n');
          if (rows.length > 100 || width > 30 || text.length > 12000) { notify('表格最多 100 列、30 欄。'); return; }
          input.value = text; renderPreview(); draw();
        };
        let focus = [0, 0];
        const draw = () => {
          const rows = read(); grid.replaceChildren();
          const table = element('table');
          rows.forEach((row, r) => {
            const tr = element('tr');
            Array.from({ length: Math.max(...rows.map(item => item.length)) }, (_, c) => row[c] ?? '').forEach((cell, c) => {
              const td = element('td'), field = element('input'); field.value = cell;
              field.setAttribute('aria-label', `第 ${r + 1} 列第 ${c + 1} 欄`);
              field.addEventListener('focus', () => { focus = [r, c]; });
              field.addEventListener('input', () => {
                const next = read(); while (next[r].length <= c) next[r].push('');
                next[r][c] = field.value.replace(/[\t\n]/g, ' '); input.value = next.map(item => item.join('\t')).join('\n'); renderPreview();
              });
              td.append(field); tr.append(td);
            });
            table.append(tr);
          });
          grid.append(table);
        };
        const tool = (icon, label, change) => button(pane, icon, label, () => {
          const rows = read();
          const r = Math.max(0, Math.min(focus[0], rows.length - 1));
          const c = Math.max(0, Math.min(focus[1], width(rows) - 1));
          focus = [r, c];
          change(rows, r, c);
          write(rows);
        });
        const width = rows => Math.max(...rows.map(row => row.length));
        const span = (rows, r, c) => {
          while (c > 0 && rows[r][c] === '<') c -= 1;
          while (r > 0 && rows[r][c] === '^') r -= 1;
          let r2 = r, c2 = c;
          while (rows[r][c2 + 1] === '<') c2 += 1;
          while (rows[r2 + 1] && rows[r2 + 1][c] === '^') r2 += 1;
          return { r, c, r2, c2 };
        };
        tool('call_merge', '向右合併儲存格', (rows, r, c) => {
          const s = span(rows, r, c);
          if (s.c2 + 1 >= width(rows) || ['<', '^'].includes(rows[s.r][s.c2 + 1])) return;
          const neighbor = span(rows, s.r, s.c2 + 1);
          if (neighbor.r !== s.r || neighbor.c !== s.c2 + 1 || neighbor.r2 !== s.r2) return;
          for (let y = neighbor.r; y <= neighbor.r2; y += 1) {
            for (let x = neighbor.c; x <= neighbor.c2; x += 1) rows[y][x] = '<';
          }
          focus = [s.r, s.c];
        });
        tool('vertical_align_bottom', '向下合併儲存格', (rows, r, c) => {
          const s = span(rows, r, c);
          if (s.r2 + 1 >= rows.length || ['<', '^'].includes(rows[s.r2 + 1][s.c])) return;
          const neighbor = span(rows, s.r2 + 1, s.c);
          if (neighbor.r !== s.r2 + 1 || neighbor.c !== s.c || neighbor.c2 !== s.c2) return;
          for (let y = neighbor.r; y <= neighbor.r2; y += 1) {
            for (let x = neighbor.c; x <= neighbor.c2; x += 1) rows[y][x] = x === s.c ? '^' : '<';
          }
          focus = [s.r, s.c];
        });
        tool('call_split', '拆分儲存格', (rows, r, c) => {
          const s = span(rows, r, c);
          for (let y = s.r; y <= s.r2; y += 1) for (let x = s.c; x <= s.c2; x += 1) if (y !== s.r || x !== s.c) rows[y][x] = '';
          focus = [s.r, s.c];
        });
        tool('keyboard_double_arrow_up', '上方插入列', (rows, r) => rows.splice(r, 0, Array(width(rows)).fill('')));
        tool('keyboard_double_arrow_down', '下方插入列', (rows, r) => rows.splice(r + 1, 0, Array(width(rows)).fill('')));
        tool('keyboard_double_arrow_left', '左方插入欄', (rows, r, c) => rows.forEach(row => row.splice(c, 0, '')));
        tool('keyboard_double_arrow_right', '右方插入欄', (rows, r, c) => rows.forEach(row => row.splice(c + 1, 0, '')));
        tool('arrow_upward', '此列上移', (rows, r) => { if (r > 0) { [rows[r - 1], rows[r]] = [rows[r], rows[r - 1]]; focus[0] = r - 1; } });
        tool('arrow_downward', '此列下移', (rows, r) => { if (r < rows.length - 1) { [rows[r + 1], rows[r]] = [rows[r], rows[r + 1]]; focus[0] = r + 1; } });
        tool('arrow_back', '此欄左移', (rows, r, c) => { if (c > 0) { rows.forEach(row => { [row[c - 1], row[c]] = [row[c], row[c - 1]]; }); focus[1] = c - 1; } });
        tool('arrow_forward', '此欄右移', (rows, r, c) => { if (c < width(rows) - 1) { rows.forEach(row => { [row[c + 1], row[c]] = [row[c], row[c + 1]]; }); focus[1] = c + 1; } });
        tool('table_rows', '刪除此列', (rows, r) => { if (rows.length > 1) rows.splice(r, 1); focus[0] = Math.max(0, r - (r >= rows.length ? 1 : 0)); });
        tool('view_column', '刪除此欄', (rows, r, c) => { if (width(rows) > 1) { rows.forEach(row => row.splice(c, 1)); focus[1] = Math.max(0, c - (c >= width(rows) ? 1 : 0)); } });
        pane.draw = draw;
      }
      const language = element('input'); language.value = block.language || ''; language.maxLength = 40;
      language.setAttribute('aria-label', '程式語言'); language.placeholder = '程式語言';
      if (block.type === 'code') pane.append(language);
      const preview = element('div'); preview.setAttribute('aria-label', '預覽'); pane.append(preview);
      sourceDraft = { id: block.id, body: block.body, language: block.language || '', dirty: false };
      function renderPreview(event) {
        if (sourceDraft) {
          sourceDraft.body = input.value; sourceDraft.language = language.value;
          sourceDraft.dirty = input.value !== block.body || language.value !== (block.language || '');
        }
        if (event?.target === input && !composing && !event.isComposing
          && ['deleteContentBackward', 'deleteContentForward'].includes(event.inputType) && !input.value && !block.title) {
          if (removeSelected()) closeDialog(); return;
        }
        preview.replaceChildren();
        if (rich()?.render) {
          try { preview.append(rich().render({ ...block, body: input.value, language: language.value })); }
          catch { preview.textContent = input.value; }
        } else preview.textContent = input.value;
      }
      input.addEventListener('input', event => { renderPreview(event); pane.draw?.(); }); language.addEventListener('input', renderPreview);
      input.addEventListener('keydown', event => {
        if (['Backspace', 'Delete'].includes(event.key) && !event.isComposing && !composing
          && !input.value && !block.title) {
          event.preventDefault(); if (removeSelected()) closeDialog(); return;
        }
        if (event.key !== 'Tab' || event.shiftKey || block.type !== 'table') return;
        event.preventDefault(); input.setRangeText('\t', input.selectionStart, input.selectionEnd, 'end'); renderPreview(); pane.draw?.();
      });
      button(pane, 'check', '套用原始內容', () => {
        if (!flush()) return;
        closeDialog(); reselect(block.id, true);
      });
      renderPreview(); pane.draw?.(); input.focus();
    }
    function mediaEditor(type) {
      if (!flush()) return;
      const item = selectedNow();
      const existing = !type && item?.added && getDraft().blocks.find(value => value.id === item.id);
      const kind = type || existing?.type;
      if (!MEDIA_TYPES.has(kind)) return;
      const pane = makeDialog('媒體網址／媒體庫');
      const label = element('label', '', '公開媒體網址');
      const input = element('input'); input.type = 'url'; input.value = existing?.url || '';
      input.setAttribute('aria-label', '公開媒體網址'); label.append(input); pane.append(label);
      const library = element('select'); library.hidden = true; library.setAttribute('aria-label', '現有公開媒體網址');
      library.append(new global.Option('選擇網站現有媒體', ''));
      const urls = new Set();
      for (const node of root.querySelectorAll('img[src],audio[src],video[src],source[src]')) {
        if (node.closest('form,[data-site-editor-protected]') || (baseline.PROTECTED && node.closest(baseline.PROTECTED))) continue;
        if (global.SiteEditorModel.safeURL(node.getAttribute('src'))) urls.add(node.getAttribute('src'));
      }
      for (const block of getDraft().blocks) if (MEDIA_TYPES.has(block.type) && block.url) urls.add(block.url);
      for (const url of urls) library.append(new global.Option(url, url));
      library.addEventListener('change', () => { if (library.value) input.value = library.value; });
      pane.append(library);
      button(pane, 'photo_library', '開啟媒體庫網址', () => { library.hidden = false; library.focus(); });
      const file = element('input'); file.type = 'file'; file.hidden = true;
      file.accept = ['image', 'logo'].includes(kind) ? 'image/png,image/jpeg,image/webp,image/gif'
        : kind === 'audio' ? 'audio/mpeg,audio/ogg,audio/wav' : 'video/mp4,video/webm';
      file.setAttribute('aria-label', '選擇本機媒體'); pane.append(file);
      const upload = button(pane, 'upload_file', uploadMedia ? '上傳本機媒體（上傳後即公開）'
        : '本機上傳未開放，請使用公開網址', () => file.click());
      upload.disabled = typeof uploadMedia !== 'function';
      file.addEventListener('change', async () => {
        const asset = file.files?.[0]; if (!asset || !enabled() || !uploadMedia) return;
        const allowed = file.accept.split(',');
        if (!allowed.includes(asset.type) || !asset.size || asset.size > 10485760) {
          notify('請選擇格式相符且 10 MB 以內的媒體。'); return;
        }
        upload.disabled = true;
        try {
          const url = await uploadMedia(asset);
          if (!enabled() || dialog !== pane || !url) return;
          if (!global.SiteEditorModel.safeURL(url) || !/^https?:\/\//i.test(url)) throw new Error('媒體網址不安全。');
          input.value = url; notify('媒體已公開上傳；請套用網址至草稿。');
        } catch (error) { if (enabled()) notify(error.message || '上傳失敗，請改用公開網址。'); }
        finally { if (upload.isConnected) upload.disabled = false; file.value = ''; }
      });
      pane.append(element('p', '', uploadMedia
        ? '檔案上傳後即公開，請勿使用私人或健康資料。10 MB 以內；公開網址亦可直接貼上。'
        : '未開放網站媒體上傳；問卷照片屬私人資料。請貼上已授權的公開媒體網址。'));
      button(pane, 'check', '套用媒體網址', () => {
        const url = global.SiteEditorModel.safeURL(input.value.trim());
        if (!url || !/^(https?:\/\/|\/(?!\/))/i.test(url)) { notify('媒體須使用 https、http 或站內公開網址。'); return; }
        if (existing) {
          if (!commit(draft => {
            const target = draft.blocks.find(value => value.id === existing.id); if (target) target.url = url;
          })) return;
        } else if (!insert(kind, url)) return;
        closeDialog();
      });
      input.focus();
    }
    function componentEditor() {
      if (!flush()) return;
      const item = selectedNow();
      if (!item) return;
      const block = item.added && getDraft().blocks.find(value => value.id === item.id);
      const visual = !item.added && baseline.components?.get(item.id);
      const kind = block?.type || visual?.type;
      if (!VISUAL_TYPES.has(kind)) return;
      const patch = getDraft().patches[item.id] || {};
      const linked = !block && kind !== 'button' && visual?.element.closest('a[href]');
      const linkedEntry = linked && Array.from(baseline.links).find(([, value]) => value.element === linked);
      const pane = makeDialog('元件屬性');
      const fields = {};
      function field(name, title, value, options) {
        const label = element('label', '', title);
        const input = element(options ? 'select' : 'input');
        if (options) for (const option of options) input.append(new global.Option(option, option));
        else input.maxLength = name === 'url' || name === 'src' || name === 'href' ? 2048 : name === 'icon' ? 64 : 300;
        input.value = value; input.setAttribute('aria-label', title);
        label.append(input); pane.append(label); fields[name] = input;
      }
      if (['image', 'logo'].includes(kind)) {
        field(block ? 'url' : 'src', '圖片網址', block ? block.url : patch.src ?? visual.element.getAttribute('src') ?? '');
        field('alt', '替代文字', block ? block.alt ?? block.title : patch.alt ?? visual.element.getAttribute('alt') ?? '');
      }
      if (kind === 'icon') field('icon', 'Material 圖示名稱', block ? block.icon || 'star' : patch.icon ?? visual.element.textContent.trim());
      if (linkedEntry) field('href', '連結網址', getDraft().patches[linkedEntry[0]]?.href ?? linked.getAttribute('href'));
      if (block && (kind === 'icon' || kind === 'button')) field('label', kind === 'icon' ? '圖示說明' : '按鈕文字', block.label);
      if (kind === 'button') {
        if (block || visual.element.tagName === 'A') field(block ? 'url' : 'href', '連結網址', block ? block.url : patch.href ?? visual.element.getAttribute('href') ?? '');
        if (block) field('icon', 'Material 圖示名稱（可留空）', block.icon || '');
        field('variant', '按鈕樣式', (block || patch).variant || 'primary', global.SiteEditorModel.VARIANTS);
      }
      if (['image', 'logo'].includes(kind)) {
        const current = (block || patch).layout || {};
        const pick = (title, options, value) => {
          const label = element('label', '', title), select = element('select');
          select.setAttribute('aria-label', title);
          options.forEach(([v, text]) => select.append(new global.Option(text, v)));
          select.value = value; label.append(select); pane.append(label); return select;
        };
        const widthSelect = pick('圖片寬度', [['', '預設'], ['25', '25%'], ['50', '50%'], ['75', '75%'], ['100', '100%']], current.width ? String(current.width) : '');
        const alignSelect = pick('圖片對齊', [['', '預設'], ['left', '靠左'], ['center', '置中'], ['right', '靠右']], current.align || '');
        fields.layout = { get value() {
          const next = {};
          if (widthSelect.value) next.width = Number(widthSelect.value);
          if (alignSelect.value) next.align = alignSelect.value;
          return next;
        } };
      }
      pane.append(element('p', '', '僅支援安全網址、Material 圖示名稱與預設按鈕樣式；不接受 HTML、SVG 或任意 CSS。功能按鈕、表單與動態工具由程式管理，不能移除。'));
      button(pane, 'check', '套用元件屬性', () => {
        const values = Object.fromEntries(Object.entries(fields).map(([name, input]) => [name, input.value]));
        if (values.layout && !Object.keys(values.layout).length && !(block || patch).layout) delete values.layout;
        function apply(draft) {
          if (block) {
            const target = draft.blocks.find(value => value.id === item.id);
            if (!target) return;
            Object.assign(target, values);
            if (kind === 'button' && !values.icon) delete target.icon;
          } else {
            const own = { ...values };
            if (linkedEntry) {
              draft.patches[linkedEntry[0]] = { ...draft.patches[linkedEntry[0]], href: own.href };
              delete own.href;
            }
            draft.patches[item.id] = { ...draft.patches[item.id], ...own };
          }
        }
        try {
          const candidate = JSON.parse(JSON.stringify(getDraft())); apply(candidate);
          global.SiteEditorModel.normalize(candidate);
        } catch (error) { notify(error.message); return; }
        if (!commit(apply)) return;
        closeDialog(); reselect(item.id, true);
      });
      pane.querySelector('input,select')?.focus();
    }
    const SHORTCUTS = { bold: 'Ctrl+B', italic: 'Ctrl+I', underline: 'Ctrl+U', createLink: 'Ctrl+K', undo: 'Ctrl+Z', redo: 'Ctrl+Y' };
    function buildUI() {
      ui = element('div', 'site-editor-inline-root');
      toolbar = floating(element('div', 'site-editor-inline-ui site-editor-format-toolbar'));
      toolbar.setAttribute('role', 'toolbar'); toolbar.setAttribute('aria-label', '選取文字格式');
      for (const [command, icon, label, value] of [
        ['bold', 'format_bold', '粗體'], ['italic', 'format_italic', '斜體'],
        ['underline', 'format_underlined', '底線'], ['strikeThrough', 'format_strikethrough', '刪除線'], ['hiliteColor', 'format_color_fill', '螢光標記', '#fff59d'],
        ['subscript', 'subscript', '下標'], ['superscript', 'superscript', '上標'],
        ['createLink', 'link', '加入連結'], ['unlink', 'link_off', '移除連結'],
        ['removeFormat', 'format_clear', '清除格式'], ['undo', 'undo', '復原'], ['redo', 'redo', '重做']
      ]) {
        const node = button(toolbar, icon, label, () => format(command, value));
        const key = SHORTCUTS[command]; if (key) node.title = `${label}（${key}）`;
      }
      const color = element('input'); color.type = 'color'; color.value = '#1f2937';
      color.title = '文字顏色'; color.setAttribute('aria-label', '文字顏色');
      color.addEventListener('input', () => format('foreColor', color.value)); toolbar.append(color);
      const background = element('input'); background.type = 'color'; background.value = '#fff59d';
      background.title = '背景色'; background.setAttribute('aria-label', '背景色');
      background.addEventListener('input', () => format('hiliteColor', background.value)); toolbar.append(background);
      button(toolbar, 'format_color_reset', '清除背景色', () => format('hiliteColor', 'transparent'));
      for (const [key, icon, label] of [['left', 'format_align_left', '靠左'], ['center', 'format_align_center', '置中'],
        ['right', 'format_align_right', '靠右'], ['justify', 'format_align_justify', '左右對齊']]) {
        button(toolbar, icon, label, () => setLayout('align', key));
      }
      button(toolbar, 'format_indent_decrease', '減少縮排', () => indentBy(-1));
      button(toolbar, 'format_indent_increase', '增加縮排', () => indentBy(1));
      button(toolbar, 'find_replace', '尋找與取代', findReplace).title = '尋找與取代（Ctrl+H）';
      const pick = (label, options, command) => {
        const select = element('select'); select.setAttribute('aria-label', label);
        select.append(new global.Option(`${label}…`, ''));
        options.forEach(([value, text]) => select.append(new global.Option(text, value)));
        select.addEventListener('change', () => { if (select.value) format(command, select.value); select.value = ''; });
        toolbar.append(select);
      };
      pick('字型', [['rc-sans', '黑體'], ['rc-serif', '明體'], ['rc-kai', '楷體'], ['rc-mono', '等寬字']], 'fontName');
      const layoutPick = (label, key, options) => {
        const select = element('select'); select.setAttribute('aria-label', label);
        select.append(new global.Option(`${label}…`, ''));
        options.forEach(([value, text]) => select.append(new global.Option(text, value)));
        select.addEventListener('change', () => { const v = select.value; select.value = ''; if (v) setLayout(key, v === 'default' ? null : v); });
        toolbar.append(select);
      };
      layoutPick('行高', 'leading', [['default', '預設'], ['tight', '緊湊'], ['relaxed', '寬鬆'], ['loose', '加寬']]);
      layoutPick('字距', 'tracking', [['default', '預設'], ['tight', '緊縮'], ['wide', '加寬'], ['wider', '更寬']]);
      pick('字級', [['2', '小'], ['3', '標準'], ['4', '大'], ['5', '特大'], ['6', '超大']], 'fontSize');
      const style = element('select'); style.setAttribute('aria-label', '段落樣式');
      const labels = ['內文', '標題 1', '標題 2', '標題 3', '引文', '項目清單', '編號清單'];
      STYLES.forEach((value, index) => style.append(new global.Option(labels[index], value)));
      style.addEventListener('change', () => {
        const record = restoreSelection(); if (!record || composing) return;
        record.style = style.value; record.dirty = true; notify('段落樣式將於離開文字時套用。');
      });
      toolbar.append(style);
      const count = element('span', 'site-editor-count'); count.dataset.count = ''; count.setAttribute('aria-live', 'off'); toolbar.append(count);
      toolbar.addEventListener('pointerdown', event => { if (event.target.closest('button')) event.preventDefault(); });
      tools = floating(element('div', 'site-editor-inline-ui site-editor-component-tools'));
      tools.setAttribute('role', 'toolbar'); tools.setAttribute('aria-label', '選取元件工具');
      const add = button(tools, 'add', '在此元件後新增區塊', () => {
        menu.hidden = !menu.hidden; add.setAttribute('aria-expanded', String(!menu.hidden));
        if (!menu.hidden) { position(menu, tools.getBoundingClientRect(), true); menu.querySelector('button').focus(); }
      });
      add.setAttribute('aria-haspopup', 'menu'); add.setAttribute('aria-expanded', 'false');
      button(tools, 'arrow_upward', '向前移動（Alt + ↑）', () => move(-1)).dataset.move = 'up';
      button(tools, 'arrow_downward', '向後移動（Alt + ↓）', () => move(1)).dataset.move = 'down';
      const handle = button(tools, 'drag_indicator', '長按拖曳排序；或使用向前／向後按鈕', () => {});
      handle.style.touchAction = 'none';
      handle.addEventListener('pointerdown', event => {
        const item = selectedNow();
        if (!enabled() || composing || event.button !== 0 || !item?.movable || !item.parent) return;
        event.preventDefault(); cancelHold();
        const start = { x: event.clientX, y: event.clientY, id: event.pointerId };
        hold = { ...start, timer: global.setTimeout(() => {
          hold = null; if (!enabled()) return;
          drag = { ...start, item }; item.element.classList.add('site-editor-dragging');
          suppressClick = true;
        }, 650) };
      });
      button(tools, 'edit_note', '編輯原始內容／表格', sourceEditor).dataset.source = '';
      button(tools, 'photo_library', '更換媒體網址', () => mediaEditor()).dataset.media = '';
      button(tools, 'tune', '編輯元件屬性', componentEditor).dataset.properties = '';
      button(tools, 'delete_outline', '刪除元件', () => {
        if (global.confirm('刪除此元件？尚未儲存或發布。')) removeSelected();
      }).dataset.delete = '';
      menu = floating(element('div', 'site-editor-inline-ui site-editor-insert-menu'));
      menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', '新增區塊');
      for (const [type, icon, label] of TYPES) {
        const node = button(menu, icon, label, () => {
          menu.hidden = true;
          if (MEDIA_TYPES.has(type)) mediaEditor(type); else insert(type);
        });
        node.setAttribute('role', 'menuitem');
      }
      ui.append(toolbar, tools, menu); doc.body.append(ui);
    }
    function plainInsert(text) {
      if (doc.execCommand('insertText', false, text)) return;
      const selection = global.getSelection();
      if (!selection?.rangeCount) return;
      const current = selection.getRangeAt(0); current.deleteContents();
      const node = doc.createTextNode(text); current.insertNode(node);
      current.setStartAfter(node); current.collapse(true); selection.removeAllRanges(); selection.addRange(current);
    }
    function cancelHold() {
      if (hold) global.clearTimeout(hold.timer);
      hold = null;
    }
    function pointerDown(event) {
      if (!enabled() || event.button !== 0 || event.target.closest('.site-editor-inline-ui')) return;
      const item = component(event.target);
      if (!item) return;
      select(item); cancelHold();
      const start = { x: event.clientX, y: event.clientY, id: event.pointerId };
      const mediaTarget = Boolean(event.target.closest('img,audio,video'));
      hold = { ...start, timer: global.setTimeout(() => {
        hold = null;
        if (!enabled() || composing) return;
        const media = mediaTarget || /^(IMG|AUDIO|VIDEO)$/.test(item.element.tagName)
          || item.element.querySelector('img,audio,video') && !item.element.querySelector('[contenteditable="true"]');
        if (media) {
          suppressClick = true; select(item);
          tools.querySelector('[data-delete]').focus({ preventScroll: true });
          notify('媒體已選取；按垃圾桶確認刪除，或按 Escape 取消。'); return;
        }
        // Long-press inside text belongs to native selection; the component handle reorders it.
        if (event.target.closest('[contenteditable="true"]')) return;
        if (!item.movable || !item.parent) return;
        drag = { ...start, item }; item.element.classList.add('site-editor-dragging');
        suppressClick = true; notify('拖曳至同一容器內的元件；也可使用 Alt + ↑／↓。');
      }, 650) };
    }
    function pointerMove(event) {
      if (hold && (Math.abs(event.clientX - hold.x) > 10 || Math.abs(event.clientY - hold.y) > 10)) cancelHold();
      if (!drag) return;
      event.preventDefault();
      drag.target = component(doc.elementFromPoint(event.clientX, event.clientY));
    }
    function endDrag(cancelled) {
      cancelHold();
      if (!drag) return;
      const previous = drag; drag = null;
      previous.item.element.classList.remove('site-editor-dragging');
      if (!cancelled && previous.target?.parent === previous.item.parent && previous.target.id !== previous.item.id) {
        select(previous.item); move(0, previous.target.id);
      }
    }
    function keydown(event) {
      if (!enabled() || event.isComposing || composing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        cancelHold(); endDrag(true); toolbar.hidden = true; menu.hidden = true;
        if (dialog) closeDialog(); return;
      }
      const ownUI = event.target.closest?.('.site-editor-inline-ui');
      if (ownUI) {
        if (event.target.closest('[role="menu"]') && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          const buttons = Array.from(menu.querySelectorAll('button')), index = buttons.indexOf(doc.activeElement);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
            : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next].focus();
        }
        return;
      }
      if (!root.contains(event.target)) return;
      select(component(event.target));
      if ((event.ctrlKey || event.metaKey) && !event.altKey && ['k', 'h'].includes(event.key.toLowerCase()) && recordFor(event.target)) {
        event.preventDefault(); savedSelection();
        if (event.key.toLowerCase() === 'k') format('createLink'); else findReplace();
        return;
      }
      if (event.altKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault(); move(event.key === 'ArrowUp' ? -1 : 1); return;
      }
      if (event.altKey && (event.key === '+' || event.key === '=')) {
        event.preventDefault(); menu.hidden = false; position(menu, tools.getBoundingClientRect(), true); menu.querySelector('button').focus(); return;
      }
      if (!['Backspace', 'Delete'].includes(event.key)) return;
      const item = selectedNow();
      if (!item?.deletable || !item.parent) return;
      // Empty text may contain browser-created <br> placeholders, but never erase media or nested widgets.
      const target = emptyDeletionTarget(item);
      if (target) { event.preventDefault(); select(target); removeSelected(); }
    }
    function start() {
      if (running || !active() || !root?.querySelectorAll) return;
      running = true; wrap(); buildUI();
      listen(root, 'click', event => {
        if (!enabled()) return;
        if (event.target.closest('a')) event.preventDefault();
        if (suppressClick) { event.preventDefault(); suppressClick = false; return; }
        select(component(event.target));
      }, true);
      listen(root, 'focusin', event => {
        if (enabled()) { select(component(event.target)); updateSelection(); }
      });
      listen(root, 'input', event => {
        const record = recordFor(event.target); if (!enabled() || !record) return;
        record.dirty = true;
        if (!composing && !event.isComposing && ['deleteContentBackward', 'deleteContentForward'].includes(event.inputType)) {
          const item = component(event.target);
          const target = emptyDeletionTarget(item);
          if (target) { select(target); removeSelected(); }
        }
      });
      listen(root, 'compositionstart', () => { composing = true; cancelHold(); toolbar.hidden = true; });
      listen(root, 'compositionend', event => {
        composing = false; const record = recordFor(event.target); if (record) record.dirty = true;
      });
      listen(root, 'focusout', event => {
        if (composing || ui?.contains(event.relatedTarget) || recordFor(event.target) === recordFor(event.relatedTarget)) return;
        if (recordFor(event.target)) {
          const next = recordFor(event.relatedTarget), oldTarget = event.relatedTarget;
          if (flush() && next && !oldTarget.isConnected) {
            Promise.resolve().then(() => {
              if (enabled() && !ui?.contains(doc.activeElement)) records.get(next.id)?.element.focus({ preventScroll: true });
            });
          }
        }
      });
      listen(root, 'paste', event => {
        const record = recordFor(event.target); if (!enabled() || !record) return;
        event.preventDefault(); plainInsert((event.clipboardData?.getData('text/plain') || '').slice(0, 12000)); record.dirty = true;
      });
      listen(root, 'drop', event => { if (enabled()) event.preventDefault(); });
      listen(root, 'dragstart', event => { if (enabled()) event.preventDefault(); });
      listen(root, 'contextmenu', event => {
        if (enabled() && (drag || event.target.closest('img,audio,video'))) event.preventDefault();
      });
      listen(root, 'beforeinput', event => {
        if (!enabled()) return;
        if (event.inputType === 'insertFromDrop' || event.inputType === 'insertHTML') event.preventDefault();
        if (event.inputType === 'insertFromPaste' || event.inputType === 'insertFromPasteAsQuotation') {
          const record = recordFor(event.target);
          if (!record) return;
          event.preventDefault();
          const text = event.dataTransfer?.getData('text/plain') ?? event.data;
          if (typeof text === 'string') { plainInsert(text.slice(0, 12000)); record.dirty = true; }
        }
      });
      listen(doc, 'selectionchange', updateSelection);
      listen(doc, 'keydown', keydown);
      listen(root, 'pointerdown', pointerDown);
      listen(doc, 'pointermove', pointerMove, { passive: false });
      listen(doc, 'pointerup', () => endDrag(false));
      listen(doc, 'pointercancel', () => endDrag(true));
      const reposition = () => {
        cancelHold();
        if (selected) { const item = selectedNow(); if (item) position(tools, item.element.getBoundingClientRect(), true); }
        updateSelection();
      };
      listen(global, 'scroll', reposition, true); listen(global, 'resize', reposition);
    }
    function stop() {
      if (!running) return;
      running = false; composing = false; cancelHold(); endDrag(true);
      listeners.splice(0).forEach(remove => remove());
      selected?.element.classList.remove('site-editor-selected'); selected = null;
      cleanups.splice(0).reverse().forEach(cleanup => cleanup());
      records.clear(); ui?.remove(); ui = null; dialog = null; sourceDraft = null; range = null;
    }
    function refresh() {
      if (!running) return;
      // The controller must stop before replacing DOM; do not disrupt a live caret on a plain refresh.
      wrap();
      const item = selectedNow(); if (item) select(item);
    }
    return Object.freeze({ start, stop, refresh, flush });
  }
  global.SiteEditorInline = Object.freeze({ create });
})(globalThis);
