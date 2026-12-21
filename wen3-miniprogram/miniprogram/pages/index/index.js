const { schedule, workbook } = require('../../utils/weekly-core');
const { renderWeeklyImages } = require('../../utils/weekly-image');
const { groups, suggest, inferWeek, monday, iso, parseIso, dayMs } = schedule;
const { readRows, writeRows, fields } = workbook;

const labels = ['版块', '事项', '负责人', '时间节点', '地点', '主要协作者'];
const sourceLabels = ['板块', '事项', '负责人', '完成节点', '地点', '主要协助者'];
const limits = [100, 1000, 200, 500, 500, 1000];
const groupOptions = [{ id: null, label: '自动判断' }, ...groups];
const allGroups = [{ id: 'pending', label: '待确认分组' }, ...groups];
const warningPageSize = 15;
const maxFileSize = 25 * 1024 * 1024;

function call(api, method, options) {
  return new Promise((resolve, reject) => api[method]({ ...options, success: resolve, fail: reject }));
}

function cancelled(error) {
  return /cancel/i.test(error?.errMsg ?? '');
}

function toast(title) {
  wx.showToast({ title, icon: 'none' });
}

function groupEntries(entries, week) {
  const buckets = new Map(allGroups.map(group => [group.id, { ...group, rows: [] }]));
  for (const entry of entries) {
    const { group, problems } = suggest(entry, week);
    buckets.get(entry.group ?? group ?? 'pending').rows.push({
      ...entry, issueText: entry.group ? '' : problems.join('；'),
    });
  }
  return [...buckets.values()];
}

function preparePreview(groups, week) {
  const previewGroups = groups.map(({ id, label, rows }) => ({
    id, label, count: rows.length, rows: [],
    date: /^[0-6]$/.test(id) ? iso(week + Number(id) * dayMs).slice(5) : '',
  }));
  const updates = [];
  let update;
  let size = 0;
  for (const [groupIndex, group] of groups.entries()) {
    for (const [index, row] of group.rows.entries()) {
      const item = { ...row, canMoveUp: index > 0, canMoveDown: index + 1 < group.rows.length };
      const path = `previewGroups[${groupIndex}].rows[${index}]`;
      const weight = JSON.stringify(item).length + path.length + 4;
      // Bound each setData payload while keeping the whole week on one page.
      if (size && size + weight > 200000) {
        update = {};
        updates.push(update);
        size = 0;
      }
      if (update) update[path] = item;
      else previewGroups[groupIndex].rows.push(item);
      size += weight;
    }
  }
  return { previewGroups, updates };
}

function validFile({ name, size }) {
  return typeof name === 'string' && /\.xlsx$/i.test(name) && Number.isFinite(size) && size >= 0 && size <= maxFileSize;
}

async function saveResult(fileName, data) {
  const fs = wx.getFileSystemManager();
  const dirPath = `${wx.env.USER_DATA_PATH}/weekly-exports`;
  let files;
  try {
    files = (await call(fs, 'readdir', { dirPath })).files;
  } catch {
    await call(fs, 'mkdir', { dirPath, recursive: true });
    files = [];
  }
  const filePath = `${dirPath}/${fileName}`;
  await call(fs, 'writeFile', { filePath, data });
  // Keep the latest export available for WeChat's preview and forwarding UI.
  await Promise.all(files.filter(name => name !== fileName && name.endsWith('-整理版.xlsx'))
    .map(name => call(fs, 'unlink', { filePath: `${dirPath}/${name}` }).catch(() => {})));
  return filePath;
}

Page({
  data: {
    busy: '', fileStatus: '', fileError: false, loaded: false, loadedCount: 0,
    entryCount: 0, weekDate: '', weekEnd: '', reviewNote: '', exportStatus: '',
    exportReady: false, warnings: [], warningPage: 0, warningPages: 0,
    previewGroups: [],
    groupOptions, editor: null,
  },

  onLoad() {
    this.entries = [];
    this.warnings = [];
    this.buckets = [];
    this.loadedCount = 0;
    this.nextId = 0;
    this.draft = null;
    this.reviewVersion = 0;
  },

  onShow() {
    this.visible = true;
    this.receiveLocalWorkbook();
  },

  onHide() {
    this.visible = false;
  },

  chooseChatFile() {
    return this.chooseMessageFile('chat');
  },

  async chooseLocalFile() {
    if (this.data.busy) return;
    const platform = wx.getDeviceInfo?.().platform ?? wx.getSystemInfoSync().platform;
    if (platform === 'devtools') return this.chooseMessageFile('local');
    try {
      await call(wx, 'navigateTo', {
        url: '/pages/local-import/local-import',
        events: { workbookSelected: result => this.receiveLocalWorkbook(result) },
      });
    } catch {
      this.importError(new Error('无法打开本机文件选择页面，请重试。'));
    }
  },

  receiveLocalWorkbook(result) {
    if (result) this.pendingLocalWorkbook = result;
    if (!this.visible || !this.pendingLocalWorkbook) return;
    const workbook = this.pendingLocalWorkbook;
    this.pendingLocalWorkbook = null;
    void this.importLocalWorkbook(workbook);
  },

  async confirmReplace() {
    if (!this.entries.length) return true;
    const { confirm } = await call(wx, 'showModal', {
      title: '更换工作计划', content: '更换文件会清除当前预览和修改。继续导入吗？', confirmText: '继续导入',
    });
    return confirm;
  },

  async chooseMessageFile(source) {
    if (this.data.busy) return;
    this.setData({ busy: source });
    try {
      const { tempFiles } = await call(wx, 'chooseMessageFile', { count: 1, type: 'file', extension: ['xlsx'] });
      const file = tempFiles[0];
      if (!file) return;
      if (!validFile(file)) throw new Error('请选择 25 MB 以内的 .xlsx 文件。');
      if (!await this.confirmReplace()) return;
      this.setData({ fileStatus: '正在读取 Excel…', fileError: false });
      let buffer;
      try {
        ({ data: buffer } = await call(wx.getFileSystemManager(), 'readFile', { filePath: file.path }));
      } catch {
        throw new Error('无法读取所选文件，请重新选择。');
      }
      this.loadWorkbook(file.name, await readRows(buffer));
    } catch (error) {
      if (!cancelled(error)) this.importError(error);
    } finally {
      this.setData({ busy: '' });
    }
  },

  async importLocalWorkbook(result) {
    if (this.data.busy) return;
    this.setData({ busy: 'local' });
    try {
      const { name, rows, warnings } = result;
      if (!validFile(result)) throw new Error('请选择 25 MB 以内的 .xlsx 文件。');
      if (!Array.isArray(rows) || !rows.length || !Array.isArray(warnings)
        || !warnings.every(warning => typeof warning === 'string')
        || !rows.every(row => row && fields.every(field => typeof row[field] === 'string')
          && Number.isInteger(row.source) && Array.isArray(row.invalid)
          && row.invalid.every(label => sourceLabels.includes(label)))) {
        throw new Error('未收到完整的 Excel 内容，请重新选择文件。');
      }
      if (await this.confirmReplace()) this.loadWorkbook(name, { rows, warnings });
    } catch (error) {
      if (!cancelled(error)) this.importError(error);
    } finally {
      this.setData({ busy: '' });
    }
  },

  importError(error) {
    const message = error instanceof RangeError ? '此文件无法读取，请用 Excel 或 WPS 另存为 .xlsx 后重试。'
      : error.message || '无法打开文件选择器，请在微信中重试。';
    this.setData({ fileStatus: `${message}${this.data.loaded ? ' 当前预览仍可继续使用。' : ''}`, fileError: true });
  },

  loadWorkbook(name, { rows, warnings }) {
    this.week = inferWeek(rows);
    this.entries = rows.map(row => ({ ...row, id: ++this.nextId, group: null }));
    this.warnings = warnings;
    this.sourceName = name.replace(/\.xlsx$/i, '');
    this.loadedCount = rows.length;
    this.refreshWarningPage(0);
    this.refreshReview();
    this.setData({ loaded: true, fileStatus: `已导入 ${name}`, fileError: false });
  },

  refreshReview() {
    this.buckets = groupEntries(this.entries, this.week);
    const pending = this.buckets[0].rows.length;
    const flagged = this.buckets.slice(1).reduce((count, { rows }) => count + rows.filter(row => row.issueText).length, 0);
    const visible = this.buckets.filter(group => group.rows.length);
    const version = ++this.reviewVersion;
    const { previewGroups, updates } = preparePreview(visible, this.week);
    const batches = updates.values();
    const appendBatch = () => {
      if (version !== this.reviewVersion) return;
      const { value, done } = batches.next();
      if (!done) this.setData(value, appendBatch);
    };
    this.setData({
      loadedCount: this.loadedCount, entryCount: this.entries.length,
      weekDate: iso(this.week), weekEnd: iso(this.week + 6 * dayMs),
      reviewNote: pending ? `请先为 ${pending} 项待确认事项选择分组。`
        : flagged ? `有 ${flagged} 项时间或字段需要核对，导出时会采用当前分组。` : '',
      exportReady: !pending && this.entries.length > 0,
      exportStatus: '',
      previewGroups,
    }, appendBatch);
  },

  refreshWarningPage(page) {
    const start = page * warningPageSize;
    this.setData({
      warnings: this.warnings.slice(start, start + warningPageSize),
      warningPage: page,
      warningPages: Math.ceil(this.warnings.length / warningPageSize),
    });
  },

  changeWarningPage(event) {
    this.refreshWarningPage(this.data.warningPage + Number(event.currentTarget.dataset.step));
  },

  changeWeek(event) {
    if (this.data.busy) return;
    const date = parseIso(event.detail.value);
    if (date === null) return;
    this.week = monday(date);
    this.refreshReview();
  },

  openEditor(event) {
    if (this.data.busy) return;
    const { mode, id } = event.currentTarget.dataset;
    const entry = this.entries.find(item => item.id === Number(id));
    if (mode !== 'add' && !entry) return;
    const selected = mode === 'copy' ? 'focus' : entry?.group ?? null;
    const recommendation = entry ? suggest(entry, this.week) : null;
    const suggested = groups.find(group => group.id === recommendation?.group)?.label;
    const source = entry?.source ? `来自 Sheet1 第 ${entry.source} 行。` : '';
    const note = mode === 'copy' ? '可为学期重点另填版块和时间。' : [
      source, suggested && `建议分组为「${suggested}」。`,
      recommendation?.problems.length && `${recommendation.problems.join('；')}。`,
    ].filter(Boolean).join('');
    this.draft = { mode, entry };
    this.setData({
      editor: {
        mode, title: { add: '新增事项', edit: '编辑事项', copy: '复制到学期重点' }[mode],
        groupIndex: groupOptions.findIndex(group => group.id === selected), note,
        inputs: fields.map((name, index) => ({ name, label: labels[index], limit: limits[index], value: entry?.[name] ?? '' })),
      },
    });
  },

  selectEditorGroup(event) {
    this.setData({ 'editor.groupIndex': Number(event.detail.value) });
  },

  closeEditor() {
    this.draft = null;
    this.setData({ editor: null });
  },

  saveEntry(event) {
    if (!this.draft) return;
    const values = Object.fromEntries(fields.map(field => [field, (event.detail.value[field] ?? '').trim()]));
    if (!values.task) {
      toast('请输入事项内容。');
      return;
    }
    const { mode, entry } = this.draft;
    const group = groupOptions[this.data.editor.groupIndex].id;
    if (mode === 'edit') {
      const invalid = (entry.invalid ?? []).filter(label => !values[fields[sourceLabels.indexOf(label)]]);
      Object.assign(entry, values, { group, invalid });
    } else {
      this.entries.push({ ...values, group, id: ++this.nextId });
    }
    this.closeEditor();
    this.refreshReview();
  },

  async removeEntry() {
    const draft = this.draft;
    if (draft?.mode !== 'edit') return;
    const { confirm } = await call(wx, 'showModal', {
      title: '删除事项', content: '从本次整理结果中删除这项工作吗？', confirmText: '删除', confirmColor: '#963b2b',
    }).catch(() => ({ confirm: false }));
    if (!confirm || draft !== this.draft) return;
    this.entries = this.entries.filter(entry => entry.id !== draft.entry.id);
    this.closeEditor();
    this.refreshReview();
  },

  moveEntry(event) {
    if (this.data.busy) return;
    const { id, step, groupId } = event.currentTarget.dataset;
    const group = this.buckets.find(bucket => bucket.id === String(groupId));
    const position = group?.rows.findIndex(row => row.id === Number(id)) ?? -1;
    const other = position >= 0 ? group.rows[position + Number(step)] : null;
    if (!other) return;
    const left = this.entries.findIndex(entry => entry.id === Number(id));
    const right = this.entries.findIndex(entry => entry.id === other.id);
    [this.entries[left], this.entries[right]] = [this.entries[right], this.entries[left]];
    this.refreshReview();
  },

  async shareExcelImage() {
    if (this.data.busy || !this.data.exportReady) return;
    await new Promise(resolve => this.setData({ busy: 'image', exportStatus: '' }, resolve));
    try {
      const canvas = await new Promise(resolve => {
        wx.createSelectorQuery().select('#excel-share-canvas').fields({ node: true }).exec(results => resolve(results?.[0]?.node));
      });
      if (!canvas) throw new Error('Canvas unavailable');
      const range = `${this.data.weekDate} 至 ${this.data.weekEnd}`;
      const paths = await renderWeeklyImages(canvas, this.buckets.slice(1), range);
      if (paths.length === 1 && typeof wx.showShareImageMenu === 'function') {
        try {
          await call(wx, 'showShareImageMenu', { path: paths[0], needShowEntrance: false });
          return;
        } catch (error) {
          if (cancelled(error)) return;
        }
      }
      await call(wx, 'previewImage', { urls: paths, showmenu: true });
      this.setData({ exportStatus: paths.length > 1 ? `已生成 ${paths.length} 张截图，可滑动查看并长按逐张转发。` : '长按截图可转发到聊天。' });
    } catch {
      this.setData({ exportStatus: '无法生成或打开 Excel 截图，请重试。' });
    } finally {
      this.setData({ busy: '' });
    }
  },

  async exportResult(event) {
    if (this.data.busy || !this.data.exportReady) return;
    const share = event.currentTarget.dataset.mode === 'share';
    this.setData({ busy: share ? 'share' : 'preview', exportStatus: '' });
    try {
      const base = Array.from((this.sourceName || '周计划').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')).slice(0, 56).join('');
      const fileName = `${base}-整理版.xlsx`;
      const filePath = await saveResult(fileName, writeRows(this.buckets.slice(1)));
      if (share && typeof wx.shareFileMessage === 'function') {
        try {
          await call(wx, 'shareFileMessage', { filePath, fileName });
          this.setData({ exportStatus: '已发送整理版 Excel。' });
          return;
        } catch (error) {
          if (cancelled(error)) return;
        }
      }
      await call(wx, 'openDocument', { filePath, fileType: 'xlsx', showMenu: true });
      this.setData({ exportStatus: '可在 Excel 预览的右上角菜单中转发文件。' });
    } catch {
      this.setData({ exportStatus: '无法生成或打开 Excel，请检查微信存储空间后重试。' });
    } finally {
      this.setData({ busy: '' });
    }
  },
});
