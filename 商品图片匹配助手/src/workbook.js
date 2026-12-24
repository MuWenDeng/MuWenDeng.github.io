import ExcelJS from 'exceljs'
import SSF from 'ssf'
import { assertSupportedSource, embedImages } from './cell-images.js'

export const imageExtension = /\.(jpe?g|png)$/i
export const maxColumns = 16384
export const maxRows = 1048576
export const pictureRoles = [
  { key: 'main', label: '主图', suffix: '_主图' },
  { key: 'side', label: '侧面图', suffix: '_侧面' },
  { key: 'detail', label: '细节图', suffix: '_细节' },
]

export function newWorkbook() {
  return new ExcelJS.Workbook()
}

export function displayValue(cell) {
  const value = cell.value
  const raw = value && typeof value === 'object' && ('formula' in value || 'sharedFormula' in value)
    ? value.result
    : value
  if (raw == null || raw.error) return ''
  if (typeof raw === 'number' && cell.numFmt && cell.numFmt.toLowerCase() !== 'general') {
    try {
      return SSF.format(cell.numFmt, raw)
    } catch {
      return String(raw)
    }
  }
  if (typeof raw === 'object' && 'richText' in raw) {
    return raw.richText.map(part => part.text).join('')
  }
  if (typeof raw === 'object' && 'text' in raw) return raw.text ?? ''
  if (raw instanceof Date) return raw.toISOString().slice(0, 10)
  return String(raw)
}

export function columnLetter(number) {
  let result = ''
  while (number > 0) {
    number -= 1
    result = String.fromCharCode(65 + (number % 26)) + result
    number = Math.floor(number / 26)
  }
  return result
}

export function getColumns(sheet, header) {
  if (!sheet || !Number.isInteger(header) || header < 1 || header > maxRows) return []
  return Array.from({ length: sheet.columnCount }, (_, i) => {
    const index = i + 1
    return { index, letter: columnLetter(index), title: displayValue(sheet.getRow(header).getCell(index)) }
  })
}

const normalize = value => value.trim().toLowerCase()
const imagePadding = 8
const maxImageWidth = (255 - 1) * 7 - imagePadding
const maxImageHeight = Math.floor(409.5 * 4 / 3) - imagePadding

function findSkuForFilename(stem, skuKeys, suffixes, stripSequence) {
  if (skuKeys.has(stem)) return stem
  const withoutSuffix = name => suffixes
    .filter(suffix => name.endsWith(suffix))
    .map(suffix => name.slice(0, -suffix.length).trimEnd())
  const withoutSequence = name => name.replace(/[-_][0-9]+$/, '').trimEnd()
  const aliases = withoutSuffix(stem)
  if (stripSequence) {
    const withoutNumber = withoutSequence(stem)
    aliases.push(...aliases.map(withoutSequence), withoutNumber, ...withoutSuffix(withoutNumber))
  }
  const matchingKeys = new Set(aliases.filter(key => skuKeys.has(key)))
  if (matchingKeys.size === 1) return matchingKeys.values().next().value
}

function matchPictureRole(stem, skuKeys, roles) {
  if (skuKeys.has(stem)) return { key: stem, role: roles[0].key, fallback: true }
  let match
  for (const { key: role, suffix: rawSuffix } of roles) {
    const suffix = normalize(rawSuffix)
    if (!suffix || !stem.endsWith(suffix)) continue
    const key = stem.slice(0, -suffix.length).trimEnd()
    if (!skuKeys.has(key)) continue
    if (match) return
    match = { key, role, fallback: false }
  }
  return match
}

export function matchRows(sheet, header, skuColumn, images, rules = {}) {
  const rows = []
  const skuKeys = new Map()
  const conflictingKeys = new Set()
  const matchingColumns = [skuColumn, ...(rules.extraColumns ?? [])]
  sheet.eachRow((row, number) => {
    if (number <= header) return
    const values = matchingColumns.map(column => {
      const cell = row.getCell(column)
      return cell.isMerged && cell.master.address !== cell.address ? '' : displayValue(cell).trim()
    })
    const complete = values.every(Boolean)
    const normalized = values.map(normalize)
    const matchIdentity = complete ? JSON.stringify(normalized) : null
    const matchStem = complete ? normalized.join(rules.separator ?? '_') : ''
    if (complete) {
      if (skuKeys.has(matchStem) && skuKeys.get(matchStem) !== matchIdentity) conflictingKeys.add(matchStem)
      skuKeys.set(matchStem, matchIdentity)
    }
    rows.push({ number, sku: values[0], matchValues: values, matchIdentity, matchStem })
  })
  const suffixes = (rules.suffixes ?? '').split(/[,，、;；]/u).map(normalize).filter(Boolean)
  const index = new Map()
  for (const image of images) {
    const stem = normalize(image.name.replace(imageExtension, ''))
    if (rules.pictureRoles) {
      const match = matchPictureRole(stem, skuKeys, rules.pictureRoles)
      if (!match || conflictingKeys.has(match.key)) continue
      const group = index.get(match.key) ?? Object.fromEntries([
        ...rules.pictureRoles.map(role => [role.key, []]), ['fallback', []],
      ])
      group[match.fallback ? 'fallback' : match.role].push(image)
      index.set(match.key, group)
      continue
    }
    const key = findSkuForFilename(stem, skuKeys, suffixes, rules.stripSequence)
    if (key === undefined || conflictingKeys.has(key)) continue
    const group = index.get(key) ?? { exact: [], flexible: [] }
    group[key === stem ? 'exact' : 'flexible'].push(image)
    index.set(key, group)
  }
  return rows.map(row => {
    const group = index.get(row.matchStem)
    const matchIssue = conflictingKeys.has(row.matchStem) ? '不同组合生成了相同文件名' : ''
    if (rules.pictureRoles) {
      const slots = Object.fromEntries(rules.pictureRoles.map(({ key }, index) => {
        const candidates = (index === 0 && !group?.[key].length ? group?.fallback : group?.[key]) ?? []
        return [key, { candidates, choice: candidates.length === 1 ? candidates[0].id : '' }]
      }))
      return { ...row, matchIssue, slots }
    }
    const candidates = group ? [...group.exact, ...group.flexible] : []
    return { ...row, candidates, matchIssue, choice: candidates.length === 1 ? candidates[0].id : '' }
  })
}

export function selectedImage(row) {
  return row.manualImage ?? row.candidates.find(image => image.id === row.choice)
}

export function rowStatus(row) {
  const slots = row.slots ? Object.values(row.slots) : [row]
  if (slots.every(slot => slot.manualImage || slot.choice)) return 'matched'
  if (slots.some(slot => !selectedImage(slot) && slot.candidates.length)) return 'multiple'
  return row.matchIdentity ? 'missing' : 'blank'
}

export const statusLabels = {
  matched: '已匹配',
  missing: '缺图',
  multiple: '待选图片',
  blank: '货号为空',
}

function newReport(workbook, composite, multiImage) {
  const names = new Set(workbook.worksheets.map(sheet => sheet.name.toLowerCase()))
  let name = '图片匹配明细'
  for (let i = 2; names.has(name.toLowerCase()); i += 1) name = '图片匹配明细 ' + i
  const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] })
  sheet.columns = [
    { header: '工作表', width: 20 },
    { header: '原表行号', width: 13 },
    { header: '货号', width: 24 },
    ...(composite ? [{ header: '匹配值', width: 32 }] : []),
    ...(multiImage ? [{ header: '图片位置', width: 15 }] : []),
    { header: '异常', width: 20 },
    { header: '图片文件', width: 54 },
  ]
  const header = sheet.getRow(1)
  header.height = 25
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF213C58' } }
  header.alignment = { vertical: 'middle' }
  return sheet
}

async function prepareImage(file, size) {
  const bitmap = await createImageBitmap(file)
  try {
    const limitWidth = size ? size - imagePadding : maxImageWidth
    const limitHeight = size ? size - imagePadding : maxImageHeight
    const scale = Math.min(limitWidth / bitmap.width, limitHeight / bitmap.height, size ? Infinity : 1)
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    if (!size) {
      const buffer = new Uint8Array(await file.arrayBuffer())
      const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10]
      const png = pngSignature.every((byte, index) => buffer[index] === byte)
      const jpeg = buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255
      if (!png && !jpeg) throw new Error('图片内容必须为 JPG 或 PNG。')
      return { width, height, buffer, extension: png ? 'png' : 'jpeg' }
    }
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    context.drawImage(bitmap, 0, 0, width, height)
    const jpeg = /\.jpe?g$/i.test(file.name)
    const base64 = canvas.toDataURL(jpeg ? 'image/jpeg' : 'image/png', 0.85)
    return { width, height, base64, extension: jpeg ? 'jpeg' : 'png' }
  } finally {
    bitmap.close()
  }
}

function conflictsWithPicture(image, col, row) {
  const { tl, br, ext } = image.range
  if (br) return tl.col < col + 1 && br.col > col && tl.row < row + 1 && br.row > row
  const left = tl.nativeColOff / 9525
  const top = tl.nativeRowOff / 9525
  const sheet = tl.worksheet
  function overlaps(start, offset, extent, target, pixels) {
    if (start > target) return false
    for (let index = start; index < target; index += 1) offset -= pixels(index)
    return offset + extent > 0
  }
  return ext
    && overlaps(tl.nativeCol, left, ext.width, col, index => (sheet.getColumn(index + 1).width ?? 8.43) * 7 + 5)
    && overlaps(tl.nativeRow, top, ext.height, row, index => (sheet.getRow(index + 1).height ?? sheet.properties.defaultRowHeight ?? 15) * 4 / 3)
}

export async function exportWorkbook(source, options, rows, onProgress) {
  await assertSupportedSource(source)
  const workbook = newWorkbook()
  await workbook.xlsx.load(source)
  const sheet = workbook.getWorksheet(options.sheetId)
  const { header, size } = options
  const originalImages = sheet.getImages()
  let lastPictureColumn = sheet.columnCount
  for (const image of originalImages) {
    const { tl, br, ext } = image.range
    if (br) lastPictureColumn = Math.max(lastPictureColumn, Math.ceil(br.col))
    if (ext) {
      let end = tl.nativeCol
      let remaining = tl.nativeColOff / 9525 + ext.width
      while (remaining > 0 && end < maxColumns) {
        remaining -= (sheet.getColumn(end + 1).width ?? 8.43) * 7 + 5
        end += 1
      }
      lastPictureColumn = Math.max(lastPictureColumn, end)
    }
  }
  const multiImage = options.multiImage === true
  const roles = multiImage ? options.pictureRoles : [{ key: null, label: '图片' }]
  const firstColumn = (!multiImage && options.targetColumn) || lastPictureColumn + 1
  if (firstColumn + roles.length - 1 > maxColumns) {
    throw new Error(multiImage ? '工作表末尾没有足够的空间新增图片列。' : '工作表已无空余列，请选用已有的空白图片列。')
  }
  for (const [offset, role] of roles.entries()) {
    const column = firstColumn + offset
    const headerCell = sheet.getRow(header).getCell(column)
    if (headerCell.isMerged) throw new Error('图片列的表头是合并单元格，请选择其他列。')
    for (const row of rows) {
      if (!selectedImage(multiImage ? row.slots[role.key] : row)) continue
      const target = sheet.getRow(row.number).getCell(column)
      if (target.isMerged || target.value !== null
        || originalImages.some(image => conflictsWithPicture(image, column - 1, row.number - 1))) {
        throw new Error(`图片列的 ${target.address} 已有内容、图片或属于合并区域。请选择空白列或在末尾新增一列。`)
      }
    }
    const imageColumn = sheet.getColumn(column)
    if (imageColumn.hidden) throw new Error('所选图片列处于隐藏状态，请选择可见的列。')
    if (headerCell.value === null) headerCell.value = role.label
    if (size) imageColumn.width = Math.max(imageColumn.width ?? 0, Math.ceil(size / 7) + 1)
  }
  const composite = rows[0]?.matchValues.length > 1
  const report = newReport(workbook, composite, multiImage)
  const cache = new Map()
  const embeddedImages = []
  const embeddedCells = []
  let inserted = 0
  let issues = 0
  async function exportSlot(row, slot, role, column) {
    const selected = selectedImage(slot)
    const status = selected ? 'matched' : slot.candidates.length ? 'multiple' : row.matchIdentity ? 'missing' : 'blank'
    let issue = row.matchIssue || (composite && status === 'blank' ? '匹配列为空' : statusLabels[status])
    if (selected) {
      if (!cache.has(selected.id)) {
        try {
          const image = await prepareImage(selected.file, size)
          const id = options.imageMode === 'cell' ? embeddedImages.length : workbook.addImage(image)
          if (options.imageMode === 'cell') embeddedImages.push(image)
          cache.set(selected.id, { ...image, id })
        } catch {
          cache.set(selected.id, null)
        }
      }
      const image = cache.get(selected.id)
      if (image) {
        const excelRow = sheet.getRow(row.number)
        if (!size) {
          const imageColumn = sheet.getColumn(column)
          imageColumn.width = Math.max(imageColumn.width ?? 0, Math.ceil((image.width + imagePadding) / 7) + 1)
        }
        const rowHeight = (size || image.height + imagePadding) * 0.75
        excelRow.height = Math.max(excelRow.height ?? sheet.properties.defaultRowHeight ?? 15, rowHeight)
        if (options.imageMode === 'cell') {
          const cell = excelRow.getCell(column)
          cell.value = { error: '#VALUE!' }
          embeddedCells.push({ address: cell.address, imageIndex: image.id })
        } else {
          sheet.addImage(image.id, {
            tl: { nativeCol: column - 1, nativeRow: row.number - 1, nativeColOff: 38100, nativeRowOff: 38100 },
            ext: { width: image.width, height: image.height },
            editAs: 'oneCell',
          })
        }
        inserted += 1
        issue = ''
      } else {
        issue = '图片无法读取'
      }
    }
    if (issue) {
      issues += 1
      report.addRow([
        sheet.name, row.number, row.sku,
        ...(composite ? [row.matchValues.map(value => value || '（空）').join(' + ')] : []),
        ...(multiImage ? [role.label] : []),
        issue,
        (selected ? selected.path : slot.candidates.map(image => image.path).join(' | ')).slice(0, 32767),
      ])
    }
  }
  for (const [index, row] of rows.entries()) {
    for (const [offset, role] of roles.entries()) {
      await exportSlot(row, multiImage ? row.slots[role.key] : row, role, firstColumn + offset)
    }
    if (index % 50 === 0 || index + 1 === rows.length) onProgress(index + 1, rows.length)
  }
  if (!issues) report.getRow(2).getCell(report.columnCount - 1).value = '无匹配异常'
  if (issues) report.autoFilter = `A1:${columnLetter(report.columnCount)}${issues + 1}`
  const output = await workbook.xlsx.writeBuffer()
  const data = options.imageMode === 'cell'
    ? await embedImages(output, sheet.id, embeddedImages, embeddedCells)
    : output
  return { data, inserted, issues }
}
