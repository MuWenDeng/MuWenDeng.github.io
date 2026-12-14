(function (createWorkbook) {
  if (typeof module === 'object' && module.exports) {
    module.exports = createWorkbook;
    return;
  }
  const parser = new DOMParser();
  window.WeeklyWorkbook = createWorkbook({
    archive: window.ZipArchive,
    parseXml: source => parser.parseFromString(source, 'application/xml'),
    resolvePart(base, target) {
      const url = new URL(target, `https://workbook.invalid/${base}`);
      if (url.origin !== 'https://workbook.invalid') throw new Error('Excel 工作表链接异常。');
      return decodeURIComponent(url.pathname.slice(1));
    },
  });
})(function createWorkbook(platform) {
  'use strict';

  const { archive, parseXml, resolvePart } = platform;
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const packageRels = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const contentTypes = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const headers = ['日期', '版块', '事项', '负责人', '时间节点', '地点', '主要协作者'];
  const inputHeaders = [ ['板块', '版块'], ['事项'], ['负责人'], ['完成节点', '时间节点'], ['地点'], ['主要协助者', '主要协作者'] ];
  const fields = ['category', 'task', 'owner', 'time', 'location', 'helpers'];
  const children = (node, name) => Array.from(node?.childNodes ?? []).filter(child => child.nodeType === 1 && child.localName === name);
  const child = (node, name) => children(node, name)[0];
  const all = (node, name) => Array.from(node?.getElementsByTagNameNS('*', name) ?? []);

  async function xml(read, path, optional = false) {
    const source = await read(path);
    if (source === null && optional) return null;
    if (source === null) throw new Error('Excel 文件缺少必要的工作簿内容。');
    try {
      const document = parseXml(source);
      if (!document.documentElement || document.doctype || all(document, 'parsererror').length) throw new Error();
      return document.documentElement;
    } catch {
      throw new Error('Excel 文件中的工作表内容无法读取。');
    }
  }

  const relationPath = path => path.replace(/(^|\/)([^/]+)$/, '$1_rels/$2.rels');
  const findPart = (rels, type) => children(rels, 'Relationship').find(rel => rel.getAttribute('Type')?.endsWith(`/${type}`));
  const textOf = node => children(node, 't').concat(children(node, 'r').flatMap(run => children(run, 't'))).map(item => item.textContent).join('');
  const dateNumberFormats = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
  const timeNumberFormats = new Set([18, 19, 20, 21, 45, 46, 47]);
  const pad = number => String(number).padStart(2, '0');

  function formatNumber(value, formatId, formatCode, date1904) {
    const serial = Number(value);
    if (!Number.isFinite(serial) || serial < 0 || serial > 2958465) return value;
    const clean = (formatCode ?? '').replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '').toLowerCase();
    const hasDate = dateNumberFormats.has(formatId) || /[yd]/.test(clean);
    const hasTime = timeNumberFormats.has(formatId) || /[hs]/.test(clean) || formatId === 22;
    if (!hasDate && !hasTime) return value;
    const date = new Date(Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 31) +
      Math.round((serial - (!date1904 && serial >= 60 ? 1 : 0)) * 864e5));
    const day = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
    const time = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
    return [hasDate ? day : '', hasTime ? time : ''].filter(Boolean).join(' ');
  }

  async function readRows(buffer) {
    const read = archive.open(buffer);
    const rootRelations = await xml(read, '_rels/.rels');
    const workbookLink = findPart(rootRelations, 'officeDocument');
    if (!workbookLink) throw new Error('找不到 Excel 工作簿。');
    const workbookPath = resolvePart('', workbookLink.getAttribute('Target'));
    const [workbook, rels] = await Promise.all([xml(read, workbookPath), xml(read, relationPath(workbookPath))]);
    const sheetLink = children(child(workbook, 'sheets'), 'sheet').find(sheet => sheet.getAttribute('name') === 'Sheet1');
    if (!sheetLink) throw new Error('找不到名为 Sheet1 的工作表。请检查工作表名称。');
    const relationId = Array.from(sheetLink.attributes).find(attr => attr.localName === 'id')?.value;
    const sheetRel = children(rels, 'Relationship').find(rel => rel.getAttribute('Id') === relationId);
    if (!sheetRel) throw new Error('找不到 Sheet1 的工作表内容。');
    const getPart = type => {
      const relation = findPart(rels, type);
      return relation ? xml(read, resolvePart(workbookPath, relation.getAttribute('Target'))) : null;
    };
    const [sheet, strings, styles] = await Promise.all([
      xml(read, resolvePart(workbookPath, sheetRel.getAttribute('Target'))), getPart('sharedStrings'), getPart('styles'),
    ]);
    const shared = children(strings, 'si').map(textOf);
    const customFormats = new Map(children(child(styles, 'numFmts'), 'numFmt').map(fmt => [Number(fmt.getAttribute('numFmtId')), fmt.getAttribute('formatCode')]));
    const cellFormats = children(child(styles, 'cellXfs'), 'xf').map(format => Number(format.getAttribute('numFmtId')));
    const date1904 = ['1', 'true'].includes(child(workbook, 'workbookPr')?.getAttribute('date1904'));

    function cellValue(cell) {
      const type = cell.getAttribute('t');
      const value = child(cell, 'v')?.textContent ?? '';
      if (type === 'e') return '';
      if (type === 's') return value === '' ? '' : (shared[Number(value)] ?? '');
      if (type === 'inlineStr') return textOf(child(cell, 'is'));
      if (type === 'b') return value ? (value === '1' ? 'TRUE' : 'FALSE') : '';
      if (type === 'd') return value.replace(/T(\d\d:\d\d).*$/, (match, time) => time === '00:00' ? '' : ` ${time}`);
      if (value && (type === 'n' || !type)) {
        const formatId = cellFormats[Number(cell.getAttribute('s'))] ?? 0;
        return formatNumber(value, formatId, customFormats.get(formatId), date1904);
      }
      return value;
    }

    const rows = children(child(sheet, 'sheetData'), 'row').map((row, index) => {
      const number = Number(row.getAttribute('r')) || index + 1;
      const cells = new Map();
      for (const cell of children(row, 'c')) {
        const column = cell.getAttribute('r')?.match(/^[A-Z]+/i)?.[0].toUpperCase();
        if (column) cells.set(column, cell);
      }
      return { number, cells };
    });
    const columns = [];
    const headerAt = rows.slice(0, 20).findIndex(({ cells }) => {
      const labels = new Map(Array.from(cells, ([col, cell]) => [cellValue(cell).replace(/\s/g, ''), col]));
      const found = inputHeaders.map(aliases => aliases.map(label => labels.get(label)).find(Boolean));
      if (!found.every(Boolean)) return false;
      columns.push(...found);
      return true;
    });
    if (headerAt === -1) throw new Error('Sheet1 缺少板块、事项、负责人、完成节点、地点或主要协助者表头。');

    let category = '';
    const result = [];
    const warnings = [];
    for (const { number, cells } of rows.slice(headerAt + 1)) {
      const values = columns.map(column => cells.has(column) ? cellValue(cells.get(column)).trim() : '');
      const data = Object.fromEntries(fields.map((field, index) => [field, values[index]]));
      const invalid = columns.flatMap((column, index) => {
        const cell = cells.get(column);
        return cell && (cell.getAttribute('t') === 'e' || (child(cell, 'f') && !child(cell, 'v')?.textContent)) ? [inputHeaders[index][0]] : [];
      });
      if (data.category) category = data.category;
      if (!data.task) {
        if (invalid.length || values.slice(2).some(Boolean)) warnings.push(`第 ${number} 行缺少可读取的事项，未导入。`);
        continue;
      }
      result.push({ ...data, category, source: number, invalid });
    }
    if (!result.length) throw new Error('Sheet1 中没有可整理的事项，请检查「事项」列。');
    return { rows: result, warnings };
  }

  const escape = value => String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[<>&]/g,
    char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[char] ?? '');
  const columnWidths = [14, 14, 47.9, 9.85, 34.67, 22.79, 42.22];
  const columns = 'ABCDEFG';
  const rowColors = ['FFFFFFFF', 'FFFFE270', 'FFE5F6FF', 'FFFFE9E8', 'FFFFC000'];

  function stylesXml() {
    const fills = rowColors.map(color => `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/><bgColor indexed="64"/></patternFill></fill>`).join('');
    const font = (size, bold = false) => `<font>${bold ? '<b/>' : ''}<sz val="${size}"/><name val="FangSong"/><family val="3"/></font>`;
    const xfs = [];
    for (const fontId of [0, 1, 2]) {
      rowColors.forEach((_, index) => xfs.push(`<xf numFmtId="0" fontId="${fontId}" fillId="${index + 2}" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>`));
    }
    const border = ['left', 'right', 'top', 'bottom'].map(side => `<${side} style="thin"><color rgb="FF000000"/></${side}>`).join('');
    return `<styleSheet xmlns="${main}"><fonts count="3">${font(12)}${font(16, true)}${font(12, true)}</fonts><fills count="7"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fills}</fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${border}<diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="16"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  }

  function lineCount(value, width) {
    return String(value).split(/\r?\n/).reduce((total, line) => {
      const units = Array.from(line).reduce((sum, char) => sum + (/[^\x00-\x7F]/.test(char) ? 2 : 1), 0);
      return total + Math.max(1, Math.ceil(units / Math.max(2, width - 2)));
    }, 0);
  }

  function writeRows(groups) {
    const merges = [];
    let number = 0;
    function renderRow(values, colors, height) {
      number++;
      const cells = values.map((value, i) => {
        const ref = `${columns[i]}${number}`;
        const style = colors[i];
        return value ? `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>` : `<c r="${ref}" s="${style}"/>`;
      });
      return `<row r="${number}" ht="${height}" customHeight="1">${cells.join('')}</row>`;
    }
    const rows = [renderRow(headers, headers.map(() => 7), 21)];
    groups.filter(group => group.rows.length).forEach((group, index) => {
      const first = number + 1;
      const last = number + group.rows.length;
      const isMeeting = group.id === 'meeting';
      const isFocus = group.id === 'focus';
      const base = isMeeting ? 4 : isFocus ? 2 : index % 2 === 0 ? 1 : 3;
      if (isMeeting) merges.push(`A${first}:B${last}`);
      else if (last > first) merges.push(`A${first}:A${last}`);
      let categoryEnd = -1;
      group.rows.forEach((entry, indexInGroup) => {
        const startCategory = indexInGroup > categoryEnd;
        if (startCategory && !isMeeting && entry.category) {
          categoryEnd = indexInGroup;
          while (group.rows[categoryEnd + 1]?.category === entry.category) categoryEnd++;
          if (categoryEnd > indexInGroup) merges.push(`B${first + indexInGroup}:B${first + categoryEnd}`);
        }
        const values = [indexInGroup ? '' : group.label, (isMeeting || !startCategory) ? '' : entry.category,
          entry.task, entry.owner, entry.time, entry.location, entry.helpers];
        const normalStyle = isFocus && indexInGroup === 0 ? 5 : base;
        const colors = values.map((_, idx) => idx === 0 && isFocus ? 12 : normalStyle);
        const height = Math.min(400, Math.max(18, ...values.slice(1).map((value, i) => 15 * lineCount(value, columnWidths[i + 1]))));
        rows.push(renderRow(values, colors, height));
      });
    });

    const cols = columnWidths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('');
    const mergeXml = merges.length ? `<mergeCells count="${merges.length}">${merges.map(ref => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>` : '';
    const sheet = `<worksheet xmlns="${main}"><dimension ref="A1:G${number}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"/><cols>${cols}</cols><sheetData>${rows.join('')}</sheetData>${mergeXml}<pageMargins left="0.25" right="0.25" top="0.4" bottom="0.4" header="0.2" footer="0.2"/><pageSetup paperSize="9" orientation="landscape"/></worksheet>`;
    const overrides = [
      ['/xl/workbook.xml', 'spreadsheetml.sheet.main+xml'],
      ['/xl/worksheets/sheet1.xml', 'spreadsheetml.worksheet+xml'],
      ['/xl/styles.xml', 'spreadsheetml.styles+xml'],
    ].map(([name, type]) => `<Override PartName="${name}" ContentType="application/vnd.openxmlformats-officedocument.${type}"/>`).join('');
    const relation = (id, type, target) => `<Relationship Id="rId${id}" Type="${office}/${type}" Target="${target}"/>`;
    const parts = {
      '[Content_Types].xml': `<Types xmlns="${contentTypes}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides}</Types>`,
      '_rels/.rels': `<Relationships xmlns="${packageRels}">${relation(1, 'officeDocument', 'xl/workbook.xml')}</Relationships>`,
      'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${office}"><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="整理版" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packageRels}">${relation(1, 'worksheet', 'worksheets/sheet1.xml')}${relation(2, 'styles', 'styles.xml')}</Relationships>`,
      'xl/worksheets/sheet1.xml': sheet,
      'xl/styles.xml': stylesXml(),
    };
    return archive.write(Object.fromEntries(Object.entries(parts).map(([path, body]) => [path, declaration + body])));
  }

  return { readRows, writeRows, headers, fields };
});
