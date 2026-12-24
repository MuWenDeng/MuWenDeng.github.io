import JSZip from 'jszip'

const packageNs = 'http://schemas.openxmlformats.org/package/2006/relationships'
const contentNs = 'http://schemas.openxmlformats.org/package/2006/content-types'
const spreadsheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const officeRelationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
const richNs = 'http://schemas.microsoft.com/office/spreadsheetml/2017/richdata'
const xmlHeader = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

function parseXml(text) {
  const document = new DOMParser().parseFromString(text, 'application/xml')
  if (document.querySelector('parsererror')) throw new Error('Excel 文件结构无法读取。')
  return document
}

function serializeXml(document) {
  return xmlHeader + new XMLSerializer().serializeToString(document.documentElement)
}

export async function assertSupportedSource(data) {
  const zip = await JSZip.loadAsync(data)
  const hasRichData = Object.keys(zip.files).some(name =>
    /^xl\/(richData\/|metadata\.xml$|cellimages\.xml$)/i.test(name))
  if (hasRichData) {
    throw new Error('源 Excel 含有单元格图片或其他特殊数据，当前版本无法安全保留。请选择普通 Excel 文件。')
  }
}

export async function embedImages(data, worksheetId, images, cells) {
  if (!cells.length) return data
  const zip = await JSZip.loadAsync(data)
  const worksheetFile = zip.file(`xl/worksheets/sheet${worksheetId}.xml`)
  if (!worksheetFile) throw new Error('找不到需要插入图片的工作表。')
  const worksheet = parseXml(await worksheetFile.async('string'))
  const cellsByAddress = new Map(Array.from(
    worksheet.getElementsByTagNameNS(spreadsheetNs, 'c'),
    cell => [cell.getAttribute('r'), cell],
  ))
  for (const { address, imageIndex } of cells) {
    const cell = cellsByAddress.get(address)
    if (!cell) throw new Error(`无法写入单元格图片 ${address}。`)
    cell.setAttribute('t', 'e')
    cell.setAttribute('vm', String(imageIndex + 1))
    const value = cell.getElementsByTagNameNS(spreadsheetNs, 'v')[0]
    if (!value) throw new Error(`单元格图片 ${address} 缺少数据。`)
    value.textContent = '#VALUE!'
  }
  zip.file(worksheetFile.name, serializeXml(worksheet))

  const typesFile = zip.file('[Content_Types].xml')
  const types = parseXml(await typesFile.async('string'))
  const entries = [
    ['/xl/metadata.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml'],
    ['/xl/richData/rdRichValueTypes.xml', 'application/vnd.ms-excel.rdrichvaluetypes+xml'],
    ['/xl/richData/rdrichvalue.xml', 'application/vnd.ms-excel.rdrichvalue+xml'],
    ['/xl/richData/rdrichvaluestructure.xml', 'application/vnd.ms-excel.rdrichvaluestructure+xml'],
    ['/xl/richData/richValueRel.xml', 'application/vnd.ms-excel.richvaluerel+xml'],
  ]
  for (const [part, contentType] of entries) {
    const node = types.createElementNS(contentNs, 'Override')
    node.setAttribute('PartName', part)
    node.setAttribute('ContentType', contentType)
    types.documentElement.appendChild(node)
  }
  for (const [extension, contentType] of [['jpeg', 'image/jpeg'], ['png', 'image/png']]) {
    if (!Array.from(types.getElementsByTagNameNS(contentNs, 'Default')).some(node =>
      node.getAttribute('Extension').toLowerCase() === extension)) {
      const node = types.createElementNS(contentNs, 'Default')
      node.setAttribute('Extension', extension)
      node.setAttribute('ContentType', contentType)
      types.documentElement.appendChild(node)
    }
  }
  zip.file(typesFile.name, serializeXml(types))

  const relationshipsFile = zip.file('xl/_rels/workbook.xml.rels')
  const relationships = parseXml(await relationshipsFile.async('string'))
  const usedIds = new Set(Array.from(
    relationships.getElementsByTagNameNS(packageNs, 'Relationship'),
    node => node.getAttribute('Id'),
  ))
  let nextId = 1
  function addRelationship(type, target) {
    while (usedIds.has(`rId${nextId}`)) nextId += 1
    const id = `rId${nextId++}`
    usedIds.add(id)
    const node = relationships.createElementNS(packageNs, 'Relationship')
    node.setAttribute('Id', id)
    node.setAttribute('Type', type)
    node.setAttribute('Target', target)
    relationships.documentElement.appendChild(node)
  }
  addRelationship(officeRelationships + 'sheetMetadata', 'metadata.xml')
  addRelationship('http://schemas.microsoft.com/office/2022/10/relationships/richValueRel', 'richData/richValueRel.xml')
  addRelationship('http://schemas.microsoft.com/office/2017/06/relationships/rdRichValue', 'richData/rdrichvalue.xml')
  addRelationship('http://schemas.microsoft.com/office/2017/06/relationships/rdRichValueStructure', 'richData/rdrichvaluestructure.xml')
  addRelationship('http://schemas.microsoft.com/office/2017/06/relationships/rdRichValueTypes', 'richData/rdRichValueTypes.xml')
  zip.file(relationshipsFile.name, serializeXml(relationships))

  const future = images.map((_, index) =>
    `<bk><extLst><ext uri="{3e2802c4-a4d2-4d8b-9148-e3be6c30e623}"><xlrd:rvb i="${index}"/></ext></extLst></bk>`).join('')
  const valueMetadata = images.map((_, index) => `<bk><rc t="1" v="${index}"/></bk>`).join('')
  zip.file('xl/metadata.xml', xmlHeader +
    `<metadata xmlns="${spreadsheetNs}" xmlns:xlrd="${richNs}"><metadataTypes count="1"><metadataType name="XLRICHVALUE" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1"/></metadataTypes><futureMetadata name="XLRICHVALUE" count="${images.length}">${future}</futureMetadata><valueMetadata count="${images.length}">${valueMetadata}</valueMetadata></metadata>`)
  zip.file('xl/richData/rdrichvalue.xml', xmlHeader +
    `<rvData xmlns="${richNs}" count="${images.length}">${images.map((_, index) => `<rv s="0"><v>${index}</v><v>5</v></rv>`).join('')}</rvData>`)
  zip.file('xl/richData/rdrichvaluestructure.xml', xmlHeader +
    `<rvStructures xmlns="${richNs}" count="1"><s t="_localImage"><k n="_rvRel:LocalImageIdentifier" t="i"/><k n="CalcOrigin" t="i"/></s></rvStructures>`)
  const keys = ['_Self', '_DisplayString', '_Flags', '_Format', '_SubLabel', '_Attribution', '_Icon', '_Display', '_CanonicalPropertyNames', '_ClassificationId']
  zip.file('xl/richData/rdRichValueTypes.xml', xmlHeader +
    `<rvTypesInfo xmlns="http://schemas.microsoft.com/office/spreadsheetml/2017/richdata2" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x" xmlns:x="${spreadsheetNs}"><global><keyFlags>${keys.map(key => `<key name="${key}">${key === '_Self' ? '<flag name="ExcludeFromFile" value="1"/>' : ''}<flag name="ExcludeFromCalcComparison" value="1"/></key>`).join('')}</keyFlags></global></rvTypesInfo>`)
  zip.file('xl/richData/richValueRel.xml', xmlHeader +
    `<richValueRels xmlns="http://schemas.microsoft.com/office/spreadsheetml/2022/richvaluerel" xmlns:r="${officeRelationships.slice(0, -1)}">${images.map((_, index) => `<rel r:id="rId${index + 1}"/>`).join('')}</richValueRels>`)
  zip.file('xl/richData/_rels/richValueRel.xml.rels', xmlHeader +
    `<Relationships xmlns="${packageNs}">${images.map((image, index) => `<Relationship Id="rId${index + 1}" Type="${officeRelationships}image" Target="../media/cell-image-${index + 1}.${image.extension}"/>`).join('')}</Relationships>`)
  images.forEach((image, index) => {
    const path = `xl/media/cell-image-${index + 1}.${image.extension}`
    if (image.buffer) zip.file(path, image.buffer)
    else zip.file(path, image.base64.split(',')[1], { base64: true })
  })
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
