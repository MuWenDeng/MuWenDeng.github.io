(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const { groups, suggest, inferWeek, monday, iso, parseIso, dayMs } = WeeklySchedule;
  const { readRows, writeRows, fields, headers } = WeeklyWorkbook;
  const input = $('file');
  const review = $('review');
  const dropZone = $('drop-zone');
  const dateInput = $('week-date');
  const editor = $('editor');
  const form = $('edit-form');
  const groupSelect = form.elements.namedItem('group');
  const taskInput = form.elements.namedItem('task');
  const groupList = $('group-list');
  const download = $('download');
  let entries = [];
  let sourceName = '';
  let loadedCount = 0;
  let week = 0;
  let importing = false;
  let nextId = 0;
  let draft = null;
  let openingControl = null;

  function element(tag, value, className) {
    const node = document.createElement(tag);
    if (value != null) node.textContent = value;
    if (className) node.className = className;
    return node;
  }

  function setNotice(node, value, error = false) {
    node.textContent = value;
    node.hidden = !value;
    node.classList.toggle('error', error);
  }

  function groupedRows() {
    const buckets = new Map([...groups, { id: 'pending', label: '待确认分组' }].map(group => [group.id, { ...group, rows: [] }]));
    for (const entry of entries) {
      const { group, problems } = suggest(entry, week);
      const id = entry.group ?? group ?? 'pending';
      const issues = entry.group ? [] : problems;
      buckets.get(id).rows.push({ ...entry, issues });
    }
    return [buckets.get('pending'), ...groups.map(group => buckets.get(group.id))];
  }

  function button(label, action, entry, disabled = false) {
    const control = element('button', label, 'quiet');
    control.type = 'button';
    control.dataset.action = action;
    control.dataset.id = entry.id;
    control.disabled = disabled;
    control.setAttribute('aria-label', `${label}：${entry.task}`);
    return control;
  }

  function buildTable(group) {
    const wrap = element('div', null, 'table-wrap');
    wrap.tabIndex = 0;
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', `${group.label}事项`);
    const table = element('table');
    const head = table.createTHead().insertRow();
    for (const header of [...headers.slice(1), '操作']) {
      const th = element('th', header);
      th.scope = 'col';
      head.append(th);
    }
    const body = table.createTBody();
    group.rows.forEach((entry, entryIndex) => {
      const row = body.insertRow();
      for (const field of fields) {
        const cell = row.insertCell();
        if (field === 'task') {
          cell.append(element('span', entry.task, 'task-label'));
          if (entry.issues.length) cell.append(element('span', entry.issues.join('；'), 'task-note'));
        } else {
          cell.textContent = entry[field];
        }
      }
      const actions = row.insertCell();
      actions.className = 'action-cell';
      actions.append(button('编辑', 'edit', entry));
      if (entryIndex > 0) actions.append(button('上移', 'up', entry));
      if (entryIndex < group.rows.length - 1) actions.append(button('下移', 'down', entry));
      if (group.id !== 'focus') actions.append(button('复制到重点', 'copy', entry));
    });
    wrap.append(table);
    return wrap;
  }

  function render() {
    const buckets = groupedRows();
    const pending = buckets[0].rows.length;
    const flagged = buckets.slice(1).flatMap(group => group.rows).filter(entry => entry.issues.length).length;
    $('summary').textContent = `已导入 ${loadedCount} 项 · 当前共 ${entries.length} 项`;
    $('week-range').textContent = `${iso(week)} 至 ${iso(week + 6 * dayMs)}`;
    setNotice($('review-note'), pending ? `请先为 ${pending} 项待确认事项选择分组。` : flagged ? `有 ${flagged} 项时间或字段需要核对，导出时会采用当前分组。` : '');
    download.disabled = Boolean(pending) || !entries.length || importing;
    groupList.replaceChildren();
    for (const group of buckets) {
      if (!group.rows.length) continue;
      const block = element('section', null, 'group-block');
      const title = element('div', null, 'group-title');
      title.append(element('h3', group.label), element('span', `${group.rows.length} 项`, 'hint'));
      block.append(title, buildTable(group));
      groupList.append(block);
    }
    if (!entries.length) groupList.append(element('p', '当前没有事项，可点击「新增事项」。', 'empty-review'));
  }

  async function importFile(file) {
    if (!file || importing) return;
    const status = $('file-status');
    if (!/\.xlsx$/i.test(file.name) || file.size > 25 * 1024 * 1024) {
      setNotice(status, '请选择 25 MB 以内的 .xlsx 文件。', true);
      return;
    }
    if (entries.length && !window.confirm('更换文件会清除当前预览和修改。继续导入吗？')) return;
    importing = true;
    $('choose').disabled = true;
    download.disabled = true;
    setNotice(status, '正在读取 Excel…');
    try {
      const { rows, warnings } = await readRows(await file.arrayBuffer());
      entries = rows.map(row => ({ ...row, id: ++nextId, group: null }));
      loadedCount = rows.length;
      sourceName = file.name.replace(/\.xlsx$/i, '');
      week = inferWeek(rows);
      dateInput.value = iso(week);
      setNotice(status, `已导入 ${file.name}`);
      const issues = $('import-warnings');
      issues.replaceChildren(...warnings.map(warning => element('li', warning)));
      issues.hidden = !warnings.length;
      review.hidden = false;
      $('review-title').focus();
    } catch (error) {
      const message = error instanceof RangeError ? '此文件无法读取，请用 Excel 或 WPS 另存为 .xlsx 后重试。' : error.message;
      setNotice(status, `${message}${entries.length ? ' 当前预览仍可继续使用。' : ''}`, true);
    } finally {
      importing = false;
      $('choose').disabled = false;
      if (!review.hidden) render();
    }
  }

  function openEditor(mode, entry, control) {
    draft = { mode, entry };
    openingControl = control;
    form.reset();
    taskInput.setCustomValidity('');
    const auto = element('option', '自动判断');
    auto.value = 'auto';
    groupSelect.replaceChildren(auto, ...groups.map(({ id, label }) => {
      const option = element('option', label);
      option.value = id;
      return option;
    }));
    groupSelect.value = mode === 'copy' ? 'focus' : entry?.group ?? 'auto';
    for (const field of fields) form.elements.namedItem(field).value = entry?.[field] ?? '';
    $('editor-title').textContent = mode === 'edit' ? '编辑事项' : mode === 'copy' ? '复制到学期重点' : '新增事项';
    $('remove').hidden = mode !== 'edit';
    const source = entry?.source ? `来自 Sheet1 第 ${entry.source} 行。` : '';
    const { group, problems } = entry ? suggest(entry, week) : { group: null, problems: [] };
    const suggested = groups.find(item => item.id === group)?.label;
    const advice = mode === 'copy' ? '可为学期重点另填版块和时间。' :
      [source, suggested && `建议分组为「${suggested}」。`, problems.length && `${problems.join('；')}。`].filter(Boolean).join('');
    setNotice($('edit-note'), advice);
    editor.showModal();
    if (mode === 'edit') groupSelect.focus();
    else taskInput.focus();
  }

  $('choose').addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const file = input.files[0];
    input.value = '';
    void importFile(file);
  });

  for (const eventName of ['dragenter', 'dragover']) {
    dropZone.addEventListener(eventName, event => {
      event.preventDefault();
      dropZone.classList.add('is-over');
    });
  }
  dropZone.addEventListener('dragleave', event => {
    if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove('is-over');
  });
  dropZone.addEventListener('drop', event => {
    event.preventDefault();
    dropZone.classList.remove('is-over');
    if (event.dataTransfer.files.length > 1) {
      setNotice($('file-status'), '请一次导入一个 Excel 文件。', true);
      return;
    }
    void importFile(event.dataTransfer.files[0]);
  });

  dateInput.addEventListener('change', () => {
    const date = parseIso(dateInput.value);
    if (date === null) {
      dateInput.value = iso(week);
      return;
    }
    week = monday(date);
    dateInput.value = iso(week);
    render();
  });

  $('add').addEventListener('click', event => openEditor('add', null, event.currentTarget));
  groupList.addEventListener('click', event => {
    const control = event.target.closest('button[data-action]');
    if (!control) return;
    const { action, id } = control.dataset;
    const entry = entries.find(item => item.id === Number(id));
    if (action === 'edit' || action === 'copy') {
      openEditor(action, entry, control);
      return;
    }
    const group = groupedRows().find(bucket => bucket.rows.some(item => item.id === entry.id));
    const position = group.rows.findIndex(item => item.id === entry.id);
    const other = group.rows[position + (action === 'up' ? -1 : 1)];
    if (!other) return;
    const left = entries.indexOf(entry);
    const right = entries.findIndex(item => item.id === other.id);
    [entries[left], entries[right]] = [entries[right], entries[left]];
    render();
    (groupList.querySelector(`button[data-id="${id}"][data-action="${action}"]`) ?? groupList.querySelector(`button[data-id="${id}"]`))?.focus();
  });

  taskInput.addEventListener('input', () => taskInput.setCustomValidity(''));
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!taskInput.value.trim()) {
      taskInput.setCustomValidity('请输入事项内容。');
      taskInput.reportValidity();
      return;
    }
    const { mode, entry } = draft;
    const values = Object.fromEntries(fields.map(field => [field, form.elements.namedItem(field).value.trim()]));
    const group = groupSelect.value === 'auto' ? null : groupSelect.value;
    if (mode === 'edit') {
      const invalid = (entry.invalid ?? []).filter(label => {
        const sourceLabels = ['板块', '事项', '负责人', '完成节点', '地点', '主要协助者'];
        return !values[fields[sourceLabels.indexOf(label)]];
      });
      Object.assign(entry, values, { group, invalid });
    } else {
      entries.push({ ...values, group, id: ++nextId });
    }
    render();
    editor.close();
  });

  for (const id of ['close-editor', 'cancel']) $(id).addEventListener('click', () => editor.close());
  $('remove').addEventListener('click', () => {
    if (!window.confirm('从本次整理结果中删除这项工作吗？')) return;
    entries = entries.filter(item => item.id !== draft.entry.id);
    render();
    editor.close();
  });
  editor.addEventListener('close', () => {
    const id = draft?.entry?.id;
    const replacement = id && groupList.querySelector(`button[data-id="${id}"][data-action="edit"]`);
    if (openingControl?.isConnected) openingControl.focus();
    else (replacement || $('add')).focus();
    draft = null;
    openingControl = null;
  });

  download.addEventListener('click', () => {
    const [pending, ...output] = groupedRows();
    if (pending.rows.length || !entries.length) return;
    const file = writeRows(output);
    const link = element('a');
    const url = URL.createObjectURL(file);
    link.href = url;
    link.download = `${sourceName || '周计划'}-整理版.xlsx`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });
})();
