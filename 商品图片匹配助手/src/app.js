import { computed, createApp, nextTick, ref, shallowRef, watch } from 'vue'
import {
  exportWorkbook, getColumns, imageExtension, matchRows, maxRows,
  newWorkbook, pictureRoles, rowStatus, selectedImage, statusLabels,
} from './workbook.js'
import { assertSupportedSource } from './cell-images.js'

const pageSize = 25
const imagePageSize = 48
const sizeOptions = [64, 96, 128, 160, 200]
const settingsKey = 'sku-image-matcher-settings-v1'
const defaultSuffixes = '_主图, _正面'
const singlePicture = [{ key: null, label: '商品图片' }]
const filters = [
  { key: 'all', label: '全部行' },
  { key: 'matched', label: '已匹配' },
  { key: 'missing', label: '缺图' },
  { key: 'multiple', label: '待选图片' },
  { key: 'blank', label: '货号为空' },
]

function saveFile(data, name) {
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  const url = URL.createObjectURL(new Blob([data], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

function readSettings() {
  try {
    const settings = JSON.parse(localStorage.getItem(settingsKey) || '{}')
    return settings && typeof settings === 'object' ? settings : {}
  } catch {
    return {}
  }
}

async function sampleData() {
  const workbook = newWorkbook()
  const sheet = workbook.addWorksheet('商品清单')
  sheet.addRows([
    ['货号', '商品名称', '色号', '单价'],
    [123, '亚麻样布', '雾蓝', 19.5],
    ['FAB-208', '棉质样布', '浅绿', 24],
    ['FAB-315', '提花样布', '蜜橙', 28],
    ['FAB-404', '斜纹样布', '深灰', 18],
    ['FAB-208', '棉质样布（深绿）', '深绿', 24],
    [null, '待补货号', '白', 16],
  ])
  sheet.getCell('A2').numFmt = '00000'
  sheet.getCell('D2').numFmt = '0.00'
  sheet.getColumn(2).width = 23
  sheet.getRow(1).font = { bold: true }
  const swatches = [
    ['00123.jpg', '', '#567e9a'],
    ['fab-208.png', '', '#789783'],
    ['FAB-315.jpg', '主图/', '#c77d47'],
    ['FAB-315.png', '细节图/', '#af6548'],
    ['FAB-404_主图.png', '', '#575b62'],
    ['FAB-404-01.jpg', '', '#777a80'],
    ['00123_雾蓝.jpg', '', '#567e9a'],
    ['FAB-208_浅绿.png', '', '#789783'],
    ['FAB-208_深绿.png', '', '#315945'],
    ['FAB-208_浅绿_主图.png', '', '#789783'],
    ['FAB-208_浅绿_侧面.jpg', '', '#648471'],
    ['FAB-208_浅绿_细节.png', '', '#537464'],
    ['FAB-208_深绿_侧面.png', '', '#234739'],
    ['FAB-208_深绿_侧面.jpg', '细节图/', '#3b6956'],
  ]
  const images = await Promise.all(swatches.map(async ([name, folder, color]) => {
    const canvas = document.createElement('canvas')
    canvas.width = 240
    canvas.height = 160
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = color
    ctx.fillRect(0, 0, 240, 160)
    ctx.fillStyle = '#ffffff30'
    for (let x = 0; x < 240; x += 5) ctx.fillRect(x, 0, 1, 160)
    for (let y = 0; y < 160; y += 5) ctx.fillRect(0, y, 240, 1)
    const type = name.endsWith('.jpg') ? 'image/jpeg' : 'image/png'
    const blob = await new Promise(resolve => canvas.toBlob(resolve, type))
    return { file: new File([blob], name, { type }), path: '商品图片/' + folder + name }
  }))
  return { workbook, bytes: await workbook.xlsx.writeBuffer(), images }
}

createApp({
  setup() {
    const savedSettings = readSettings()
    let savedLayout = savedSettings.layout
    const workbook = shallowRef(null)
    const imageFiles = shallowRef([])
    const source = shallowRef(null)
    const sheetId = ref(0)
    const workbookName = ref('')
    const folderName = ref('')
    const ignored = ref(0)
    const folderReady = ref(false)
    const header = ref(1)
    const skuColumn = ref(0)
    const extraColumns = ref([])
    const separator = ref('_')
    const targetColumn = ref(0)
    const size = ref([0, ...sizeOptions].includes(savedSettings.size) ? savedSettings.size : 0)
    const imageMode = ref(['floating', 'cell'].includes(savedSettings.imageMode) ? savedSettings.imageMode : 'floating')
    const multiImage = ref(savedSettings.multiImage === true)
    const savedRoles = savedSettings.pictureRoles
    const validSavedRoles = Array.isArray(savedRoles) && savedRoles.length > 0
      && savedRoles.every(role => role && typeof role.key === 'string' && /^role-[0-9]+$|^(main|side|detail)$/.test(role.key)
        && typeof role.label === 'string' && typeof role.suffix === 'string')
      && new Set(savedRoles.map(role => role.key)).size === savedRoles.length
    const configuredRoles = ref(validSavedRoles ? savedRoles.map(role => ({ ...role })) : pictureRoles.map(role => ({
      ...role,
      suffix: typeof savedSettings.roleSuffixes?.[role.key] === 'string' ? savedSettings.roleSuffixes[role.key] : role.suffix,
    })))
    const matchMode = ref(['exact', 'flexible'].includes(savedSettings.matchMode) ? savedSettings.matchMode : 'exact')
    const filenameSuffixes = ref(typeof savedSettings.filenameSuffixes === 'string' ? savedSettings.filenameSuffixes : defaultSuffixes)
    const stripSequence = ref(savedSettings.stripSequence === true)
    const rows = ref([])
    const filter = ref('all')
    const page = ref(1)
    const busy = ref('')
    const message = ref('')
    const error = ref('')
    const settingsError = ref(false)
    const layoutNotice = ref('')
    const resetNotice = ref('')
    const thumbs = new Map()
    const candidateDialog = ref(null)
    const candidateLibrary = ref(null)
    const candidateRow = shallowRef(null)
    const candidateRole = ref(null)
    const draftChoice = ref('')
    const fillingMissing = ref(false)
    const imageSearch = ref('')
    const imagePage = ref(1)
    const applySameSku = ref(false)
    const enlargedImage = shallowRef(null)
    const previewFailures = ref(new Set())
    const previewBack = ref(null)
    const sizeMenu = ref(null)
    let enlargeTrigger = null

    const previewRoles = computed(() => multiImage.value ? configuredRoles.value : singlePicture)
    const candidateSlot = computed(() => candidateRow.value
      && (candidateRole.value ? candidateRow.value.slots[candidateRole.value.key] : candidateRow.value))
    const duplicateSuffix = computed(() => {
      if (!multiImage.value) return false
      const suffixes = configuredRoles.value.map(role => role.suffix.trim().toLowerCase()).filter(Boolean)
      return new Set(suffixes).size !== suffixes.length
    })
    const invalidRoleName = computed(() => {
      if (!multiImage.value) return false
      const names = configuredRoles.value.map(role => role.label.trim().toLowerCase())
      return names.some(name => !name) || new Set(names).size !== names.length
    })
    const dialogImages = computed(() => {
      if (!fillingMissing.value) return candidateSlot.value?.candidates ?? []
      const query = imageSearch.value.trim().toLowerCase()
      return query ? imageFiles.value.filter(image => image.path.toLowerCase().includes(query)) : imageFiles.value
    })
    const imagePageCount = computed(() => Math.max(1, Math.ceil(dialogImages.value.length / imagePageSize)))
    const galleryImages = computed(() => fillingMissing.value
      ? dialogImages.value.slice((imagePage.value - 1) * imagePageSize, imagePage.value * imagePageSize)
      : dialogImages.value)
    const draftImage = computed(() => (fillingMissing.value ? imageFiles.value : dialogImages.value)
      .find(image => image.id === draftChoice.value))
    const otherMissingRows = computed(() => {
      const key = candidateRow.value?.matchIdentity
      if (!fillingMissing.value || !key) return []
      return rows.value.filter(row => {
        if (row === candidateRow.value || row.matchIdentity !== key) return false
        const slot = candidateRole.value ? row.slots[candidateRole.value.key] : row
        return !selectedImage(slot) && !slot.candidates.length
      })
    })
    watch(imageSearch, () => { imagePage.value = 1 })
    watch([imageSearch, imagePage], () => { candidateLibrary.value?.scrollTo({ top: 0 }) })

    const sheet = computed(() => workbook.value?.getWorksheet(sheetId.value))
    const columns = computed(() => getColumns(sheet.value, header.value))
    const matchingColumns = computed(() => [skuColumn.value, ...extraColumns.value])
    const additionalColumns = computed(() => columns.value.filter(col =>
      !matchingColumns.value.includes(col.index) && (multiImage.value || col.index !== targetColumn.value)))
    const extraColumnLabels = computed(() => extraColumns.value.map(index => columns.value.find(col => col.index === index)).filter(Boolean))
    const headerValid = computed(() => Number.isInteger(header.value)
      && header.value >= 1 && header.value <= Math.min(sheet.value?.rowCount ?? 0, maxRows))
    const counts = computed(() => {
      const summary = { all: rows.value.length, matched: 0, missing: 0, multiple: 0, blank: 0 }
      for (const row of rows.value) summary[rowStatus(row)] += 1
      return summary
    })
    const filteredRows = computed(() => filter.value === 'all'
      ? rows.value
      : rows.value.filter(row => rowStatus(row) === filter.value))
    const pageCount = computed(() => Math.max(1, Math.ceil(filteredRows.value.length / pageSize)))
    const visibleRows = computed(() => filteredRows.value.slice((page.value - 1) * pageSize, page.value * pageSize))
    const canExport = computed(() => !!source.value && rows.value.length > 0
      && !duplicateSuffix.value && !invalidRoleName.value && (multiImage.value || !matchingColumns.value.includes(targetColumn.value)))

    function confirmLeaving(event) {
      event.preventDefault()
      event.returnValue = ''
    }

    watch([source, folderReady], ([file, folder]) => {
      if (file || folder) window.addEventListener('beforeunload', confirmLeaving)
      else window.removeEventListener('beforeunload', confirmLeaving)
    }, { flush: 'sync' })

    function defaultSkuColumn(available) {
      return available.find(col => /^(货号|款号|商品编码|商品货号|产品编号|sku(?:\s*(?:编号|编码))?)$/i.test(col.title.trim()))?.index
        ?? available[0]?.index ?? 0
    }

    watch(columns, available => {
      if (!available.length) {
        skuColumn.value = 0
        targetColumn.value = 0
        if (extraColumns.value.length) extraColumns.value = []
        return
      }
      if (!available.some(col => col.index === skuColumn.value)) {
        skuColumn.value = defaultSkuColumn(available)
      }
      if (!available.some(col => col.index === targetColumn.value)) targetColumn.value = 0
      const validExtras = extraColumns.value.filter(index =>
        index !== skuColumn.value && index !== targetColumn.value && available.some(col => col.index === index))
      if (validExtras.length !== extraColumns.value.length) extraColumns.value = validExtras
    })

    const matchRules = computed(() => ({
      extraColumns: extraColumns.value,
      separator: separator.value,
      suffixes: matchMode.value === 'flexible' ? filenameSuffixes.value : '',
      stripSequence: matchMode.value === 'flexible' && stripSequence.value,
      pictureRoles: multiImage.value ? configuredRoles.value.map(role => ({ ...role })) : undefined,
    }))

    const matchingInputs = [sheet, header, skuColumn, extraColumns, imageFiles, folderReady, multiImage]
    watch([...matchingInputs, matchRules], (current, previous) => {
      error.value = ''
      message.value = ''
      const matchedRows = sheet.value && headerValid.value && skuColumn.value && folderReady.value
        ? matchRows(sheet.value, header.value, skuColumn.value, imageFiles.value, matchRules.value)
        : []
      if (matchingInputs.every((_, index) => current[index] === previous[index])) {
        const priorRows = new Map(rows.value.map(row => [row.number, row]))
        for (const row of matchedRows) {
          const prior = priorRows.get(row.number)
          if (!prior) continue
          for (const { key } of previewRoles.value) {
            const previousSlot = key ? prior.slots?.[key] : prior
            const slot = key ? row.slots[key] : row
            if (previousSlot?.manualImage) slot.manualImage = previousSlot.manualImage
            if (previousSlot?.choice && slot.candidates.some(image => image.id === previousSlot.choice)) {
              slot.choice = previousSlot.choice
            }
          }
        }
      }
      rows.value = matchedRows
      filter.value = 'all'
      page.value = 1
    })
    watch(filter, () => { page.value = 1 })
    watch(pageCount, count => { page.value = Math.min(page.value, count) })

    function saveSettings() {
      try {
        localStorage.setItem(settingsKey, JSON.stringify({
          size: size.value,
          imageMode: imageMode.value,
          multiImage: multiImage.value,
          pictureRoles: configuredRoles.value,
          matchMode: matchMode.value,
          filenameSuffixes: filenameSuffixes.value,
          stripSequence: stripSequence.value,
          layout: savedLayout,
        }))
        settingsError.value = false
      } catch {
        settingsError.value = true
      }
    }

    watch([size, imageMode, matchMode, filenameSuffixes, stripSequence, multiImage, configuredRoles], saveSettings, { deep: true })
    watch([size, imageMode, matchMode, filenameSuffixes, stripSequence, sheetId, header, skuColumn, extraColumns, separator, targetColumn, multiImage, configuredRoles], () => {
      resetNotice.value = ''
    }, { deep: true })

    async function resetSettings() {
      if (busy.value) return
      savedLayout = undefined
      size.value = 0
      imageMode.value = 'floating'
      multiImage.value = false
      configuredRoles.value = pictureRoles.map(role => ({ ...role }))
      matchMode.value = 'exact'
      filenameSuffixes.value = defaultSuffixes
      stripSequence.value = false
      header.value = 1
      targetColumn.value = 0
      extraColumns.value = []
      separator.value = '_'
      if (workbook.value) {
        sheetId.value = (workbook.value.worksheets.find(item => item.state === 'visible')
          ?? workbook.value.worksheets[0]).id
        skuColumn.value = defaultSkuColumn(getColumns(workbook.value.getWorksheet(sheetId.value), 1))
      } else {
        sheetId.value = 0
        skuColumn.value = 0
      }
      layoutNotice.value = ''
      if (sizeMenu.value) sizeMenu.value.open = false
      await nextTick()
      saveSettings()
      resetNotice.value = settingsError.value ? '' : '已恢复默认配置。'
    }

    function saveLayout() {
      if (!sheet.value || !headerValid.value) return
      const sku = columns.value.find(col => col.index === skuColumn.value)
      const target = columns.value.find(col => col.index === targetColumn.value)
      if (!sku || (targetColumn.value && (!target || target.index === sku.index))) return
      savedLayout = {
        sheetName: sheet.value.name,
        header: header.value,
        sku: { index: sku.index, title: sku.title },
        extraColumns: extraColumnLabels.value.map(({ index, title }) => ({ index, title })),
        separator: separator.value,
        target: target ? { index: target.index, title: target.title } : null,
      }
      layoutNotice.value = ''
      saveSettings()
    }

    function useWorkbook(book, bytes, name) {
      header.value = 1
      skuColumn.value = 0
      targetColumn.value = 0
      extraColumns.value = []
      separator.value = '_'
      workbook.value = book
      source.value = bytes
      workbookName.value = name
      const defaultSheet = book.worksheets.find(item => item.state === 'visible') ?? book.worksheets[0]
      const layoutSheet = typeof savedLayout?.sheetName === 'string'
        ? book.worksheets.find(item => item.name === savedLayout.sheetName)
        : null
      const layoutHeader = savedLayout?.header
      const layoutColumns = layoutSheet && Number.isInteger(layoutHeader)
        && layoutHeader >= 1 && layoutHeader <= layoutSheet.rowCount
        ? getColumns(layoutSheet, layoutHeader)
        : []
      const matchesColumn = saved => saved && Number.isInteger(saved.index)
        && layoutColumns.some(column => column.index === saved.index && column.title === saved.title)
      const savedExtras = Array.isArray(savedLayout?.extraColumns) ? savedLayout.extraColumns : []
      const validLayout = matchesColumn(savedLayout?.sku)
        && (savedLayout?.target === null || matchesColumn(savedLayout?.target))
        && (!savedLayout?.target || savedLayout.target.index !== savedLayout.sku.index)
        && savedExtras.every(col => matchesColumn(col) && col.index !== savedLayout.sku.index && col.index !== savedLayout.target?.index)
        && new Set(savedExtras.map(col => col.index)).size === savedExtras.length
      sheetId.value = validLayout ? layoutSheet.id : defaultSheet.id
      if (validLayout) {
        header.value = layoutHeader
        skuColumn.value = savedLayout.sku.index
        targetColumn.value = savedLayout.target?.index ?? 0
        extraColumns.value = savedExtras.map(col => col.index)
        if (['_', '-', ' ', ''].includes(savedLayout.separator)) separator.value = savedLayout.separator
      }
      layoutNotice.value = savedLayout && !validLayout
        ? '已保存的工作表或表头与当前文件不一致，请检查列设置。'
        : ''
    }

    async function openWorkbook(event) {
      const file = event.target.files[0]
      event.target.value = ''
      if (!file) return
      error.value = ''
      message.value = ''
      if (!/\.xlsx$/i.test(file.name)) {
        error.value = '请选择 .xlsx 文件。旧版 .xls 可以先用 Excel 或 WPS 另存为 .xlsx。'
        return
      }
      busy.value = '正在读取 Excel…'
      try {
        const bytes = await file.arrayBuffer()
        await assertSupportedSource(bytes)
        const book = newWorkbook()
        await book.xlsx.load(bytes)
        if (!book.worksheets.length) throw new Error('工作簿为空')
        useWorkbook(book, bytes, file.name)
      } catch (cause) {
        error.value = cause.message?.startsWith('源 Excel 含有')
          ? cause.message
          : '无法读取此 Excel。请确认文件可以正常打开、未加密，并且是 .xlsx 格式。'
      } finally {
        busy.value = ''
      }
    }

    function useImages(entries, name) {
      for (const url of thumbs.values()) URL.revokeObjectURL(url)
      thumbs.clear()
      previewFailures.value.clear()
      const files = entries.filter(({ file }) => imageExtension.test(file.name))
      files.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', { numeric: true }))
      imageFiles.value = files.map(({ file, path }, index) => ({ id: String(index + 1), file, path, name: file.name }))
      ignored.value = entries.length - files.length
      folderName.value = name
      folderReady.value = true
    }

    function openImages(event) {
      const files = Array.from(event.target.files)
      event.target.value = ''
      if (!files.length) return
      useImages(
        files.map(file => ({ file, path: file.webkitRelativePath || file.name })),
        files[0].webkitRelativePath.split('/')[0] || '已选图片',
      )
    }

    function thumbnail(image) {
      if (!image) return ''
      if (!thumbs.has(image.id)) thumbs.set(image.id, URL.createObjectURL(image.file))
      return thumbs.get(image.id)
    }

    async function openCandidates(row, manual = false, role = null) {
      if (busy.value || candidateRow.value) return
      candidateRow.value = row
      candidateRole.value = role?.key ? role : null
      fillingMissing.value = manual
      draftChoice.value = manual ? candidateSlot.value.manualImage?.id ?? '' : candidateSlot.value.choice
      await nextTick()
      candidateDialog.value.showModal()
    }

    async function enlargeCandidate(image, event) {
      enlargeTrigger = event.currentTarget
      enlargedImage.value = image
      await nextTick()
      previewBack.value?.focus()
    }

    async function backToCandidates() {
      enlargedImage.value = null
      const trigger = enlargeTrigger
      enlargeTrigger = null
      await nextTick()
      trigger?.focus()
    }

    function confirmCandidate(id) {
      if (!candidateRow.value) return
      if (fillingMissing.value) {
        const image = id ? draftImage.value : null
        if (id && (!image || previewFailures.value.has(id))) return
        const alsoFill = image && applySameSku.value ? otherMissingRows.value : []
        candidateSlot.value.manualImage = image
        for (const row of alsoFill) {
          const slot = candidateRole.value ? row.slots[candidateRole.value.key] : row
          slot.manualImage = image
        }
      } else {
        candidateSlot.value.choice = id
      }
      message.value = ''
      error.value = ''
      candidateDialog.value.close()
    }

    function clearCandidateDialog() {
      candidateRow.value = null
      candidateRole.value = null
      draftChoice.value = ''
      fillingMissing.value = false
      imageSearch.value = ''
      imagePage.value = 1
      applySameSku.value = false
      enlargedImage.value = null
      enlargeTrigger = null
    }

    function selectSize(value) {
      size.value = value
      sizeMenu.value.open = false
      sizeMenu.value.querySelector('summary').focus()
    }

    function sizeMenuKeydown(event) {
      if (event.key === 'Escape' && sizeMenu.value.open) {
        event.preventDefault()
        sizeMenu.value.open = false
        sizeMenu.value.querySelector('summary').focus()
        return
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      sizeMenu.value.open = true
      nextTick(() => {
        const choices = [...sizeMenu.value.querySelectorAll('[data-size-option]')]
        const index = choices.indexOf(document.activeElement)
        let next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : index
        if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % choices.length
        if (event.key === 'ArrowUp') next = index < 0 ? choices.length - 1 : (index + choices.length - 1) % choices.length
        choices[next]?.focus()
      })
    }

    function sizeMenuFocusOut(event) {
      if (!sizeMenu.value?.contains(event.relatedTarget)) sizeMenu.value.open = false
    }

    async function loadSample() {
      busy.value = '正在生成样例…'
      error.value = ''
      message.value = ''
      try {
        const demo = await sampleData()
        useWorkbook(demo.workbook, demo.bytes, '商品清单样例.xlsx')
        useImages(demo.images, '商品图片')
      } catch {
        error.value = '样例加载失败，请刷新页面重试。'
      } finally {
        busy.value = ''
      }
    }

    async function download() {
      if (!canExport.value || busy.value) return
      error.value = ''
      message.value = ''
      busy.value = '正在准备导出…'
      try {
        const result = await exportWorkbook(source.value, {
          sheetId: sheetId.value, header: header.value, targetColumn: targetColumn.value,
          size: size.value, imageMode: imageMode.value, multiImage: multiImage.value,
          pictureRoles: configuredRoles.value.map(role => ({ ...role, label: role.label.trim() })),
        }, rows.value, (current, total) => {
          busy.value = `正在处理第 ${current} / ${total} 行…`
        })
        const name = workbookName.value.replace(/\.xlsx$/i, '') + ' - 带图.xlsx'
        saveFile(result.data, name)
        message.value = `已导出 ${result.inserted} 张图片，异常明细 ${result.issues} 行。`
      } catch (cause) {
        error.value = cause.message || '导出失败。请检查源表及图片后重试。'
      } finally {
        busy.value = ''
      }
    }

    async function changeSheet() {
      skuColumn.value = 0
      targetColumn.value = 0
      header.value = 1
      extraColumns.value = []
      await nextTick()
      saveLayout()
    }

    function addMatchingColumn(event) {
      const index = Number(event.target.value)
      event.target.value = ''
      if (!additionalColumns.value.some(column => column.index === index)) return
      if (index === targetColumn.value) targetColumn.value = 0
      extraColumns.value = [...extraColumns.value, index]
      saveLayout()
    }

    function removeMatchingColumn(index) {
      extraColumns.value = extraColumns.value.filter(column => column !== index)
      saveLayout()
    }

    function statusLabel(row) {
      const status = rowStatus(row)
      return status === 'blank' && extraColumns.value.length ? '匹配列为空' : statusLabels[status]
    }

    function addPictureRole() {
      let number = 1
      while (configuredRoles.value.some(role => role.key === `role-${number}`)) number += 1
      configuredRoles.value.push({ key: `role-${number}`, label: `图片${number}`, suffix: '' })
    }

    function removePictureRole(key) {
      if (configuredRoles.value.length > 1) {
        configuredRoles.value = configuredRoles.value.filter(role => role.key !== key)
      }
    }

    return {
      workbook, imageFiles, sheetId, workbookName, folderName, ignored, folderReady,
      header, skuColumn, targetColumn, size, sizeOptions, imageMode, rows, filter, filters, page, pageCount,
      matchMode, filenameSuffixes, stripSequence,
      settingsError, layoutNotice, resetNotice, saveLayout, resetSettings,
      pageSize, counts, filteredRows, visibleRows, busy, message, error, columns, headerValid,
      canExport, rowStatus, selectedImage, statusLabel, openWorkbook, openImages, thumbnail, loadSample,
      download, changeSheet, multiImage, configuredRoles, previewRoles, duplicateSuffix, invalidRoleName, candidateSlot, candidateRole,
      candidateDialog, candidateLibrary, candidateRow, draftChoice, enlargedImage, previewFailures, previewBack,
      openCandidates, enlargeCandidate, backToCandidates, confirmCandidate, clearCandidateDialog,
      fillingMissing, imageSearch, imagePage, imagePageCount, galleryImages, draftImage, applySameSku, otherMissingRows,
      matchingColumns, additionalColumns, extraColumnLabels, separator, addMatchingColumn, removeMatchingColumn,
      sizeMenu, selectSize, sizeMenuKeydown, sizeMenuFocusOut,
      addPictureRole, removePictureRole,
    }
  },
}).mount('#app')
