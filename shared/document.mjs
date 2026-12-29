import {
  Document,
  Paragraph,
  HeadingLevel,
  TextRun,
  Table,
  TableRow,
  TableCell,
  Packer,
  Footer,
  PageNumber,
  PageBreak,
  LineRuleType,
  VerticalAlign,
  AlignmentType,
  WidthType,
  BorderStyle,
  LevelFormat,
  TableLayoutType,
} from 'docx'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfm } from 'micromark-extension-gfm'
import { gfmFromMarkdown } from 'mdast-util-gfm'

const font = { ascii: 'Times New Roman', hAnsi: 'Times New Roman', eastAsia: '宋体' }
// Dimensions use twips. Word encodes run sizes in half-points and automatic line spacing in 240ths.
const bodyText = { font, size: 24, color: '000000' }
const bodySpacing = { line: 360, lineRule: LineRuleType.AUTO, after: 120 }
const headingSizes = [40, 36, 32, 28, 26, 24]
const center = AlignmentType.CENTER
const pageWidth = 9080
const widthOf = (size) => ({ size, type: WidthType.DXA })
const textOnly = (value) =>
  String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
const label = (value) => textOnly(value).replace(/\s+/g, ' ').trim()

export function documentFilename(name) {
  const suffix = '-投标技术方案.docx'
  const cleaned = label(name)
    .replace(/[\\/:*?"<>|\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '')
  // Preserve whole Unicode characters and leave room for the suffix on byte-limited filesystems.
  const utf8 = new TextEncoder()
  let bytes = utf8.encode(suffix).length
  let title = ''
  for (const char of cleaned) {
    bytes += utf8.encode(char).length
    if (bytes > 255) break
    title += char
  }
  return (title.trim() || '未命名项目') + suffix
}

function timestamp(value) {
  if (value == null || value === '') return '未记录'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '未记录'
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const { year, month, day, hour, minute } = Object.fromEntries(
    parts.map(({ type, value }) => [type, value]),
  )
  return year + '-' + month + '-' + day + ' ' + hour + ':' + minute
}

function borders(color, size = 5) {
  const line = { style: BorderStyle.SINGLE, color, size }
  return {
    top: line,
    bottom: line,
    left: line,
    right: line,
    insideHorizontal: line,
    insideVertical: line,
  }
}

function pageBreak() {
  return new Paragraph({
    spacing: { before: 0, after: 0, line: 20, lineRule: LineRuleType.EXACT },
    children: [new PageBreak()],
  })
}

function cover(project) {
  const rows = [
    ['招标单位', label(project.bidder) || '未记录'],
    ['负责人', label(project.owner) || '未指定'],
    ['截标时间', label(project.deadline).match(/^\d{4}-\d{2}-\d{2}/)?.[0] || '未设置'],
    ['上传文件', label(project.fileName) || '未记录'],
    ['生成时间', timestamp(project.completedAt)],
  ]
  const widths = [2100, 6360]
  return [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      alignment: center,
      keepNext: true,
      spacing: { before: 2250, after: 960, line: 320, lineRule: LineRuleType.AUTO },
      children: [
        new TextRun({
          text: label(project.name) || '未命名项目',
          bold: true,
          size: 52,
          font: { ...font, eastAsia: '黑体' },
          color: '172F44',
        }),
      ],
    }),
    new Table({
      alignment: center,
      layout: TableLayoutType.FIXED,
      columnWidths: widths,
      width: widthOf(widths[0] + widths[1]),
      borders: borders('C8D4DD', 6),
      margins: { top: 220, bottom: 220, left: 220, right: 220 },
      rows: rows.map(
        (row) =>
          new TableRow({
            cantSplit: true,
            children: row.map(
              (text, i) =>
                new TableCell({
                  width: widthOf(widths[i]),
                  verticalAlign: VerticalAlign.CENTER,
                  shading: { fill: i ? 'FFFFFF' : 'EEF3F7' },
                  children: [
                    new Paragraph({
                      alignment: i ? AlignmentType.LEFT : center,
                      spacing: { before: 0, after: 0, line: 300 },
                      children: [
                        new TextRun({
                          ...bodyText,
                          text,
                          bold: i === 0,
                          color: i ? '23384B' : '25465C',
                        }),
                      ],
                    }),
                  ],
                }),
            ),
          }),
      ),
    }),
    pageBreak(),
  ]
}

const checklist = [
  '检查所有标记"待人工补充"的位置',
  '补充企业资质证书编号和有效期',
  '补充真实历史案例和合同金额',
  '核对人员简历和证书信息',
  '检查技术方案是否覆盖评分标准',
  '调整格式和排版符合招标要求',
]

function warningBox() {
  const red = 'B42326'
  function line(text, { bold = false, after = 100, before = 0, align = center } = {}) {
    return new Paragraph({
      alignment: align,
      spacing: { before, after, line: 330, lineRule: LineRuleType.AUTO },
      children: [new TextRun({ ...bodyText, text, bold, color: bold ? red : '502328' })],
    })
  }
  const heading = { color: red, bold: true, size: 36 }
  const content = [
    new Paragraph({
      alignment: center,
      spacing: { after: 330, before: 0, line: 300 },
      children: [
        new TextRun({ ...heading, font: 'Segoe UI Symbol', text: '⚠️ ' }),
        new TextRun({ ...heading, font, text: '重要提示' }),
      ],
    }),
    line('本文档由AI自动生成，仅作为技术方案初稿使用。'),
    line('请务必人工审核以下内容后再提交：', { after: 220 }),
    ...checklist.map((text, i) => line(i + 1 + '. ' + text, { align: AlignmentType.LEFT })),
    line('禁止直接提交未经审核的AI生成内容。', { bold: true, before: 260, after: 0 }),
  ]
  const width = 8460
  return new Table({
    alignment: center,
    layout: TableLayoutType.FIXED,
    columnWidths: [width],
    width: widthOf(width),
    borders: borders('C63737', 14),
    margins: { top: 560, bottom: 560, left: 850, right: 850 },
    rows: [
      new TableRow({
        cantSplit: true,
        children: [
          new TableCell({ width: widthOf(width), shading: { fill: 'FFF7F6' }, children: content }),
        ],
      }),
    ],
  })
}

function runs(node, style = {}) {
  if (node.type === 'break') return [new TextRun({ break: 1 })]
  if (node.type === 'image') return [new TextRun({ ...style, text: node.alt || '' })]
  if (node.value !== undefined) {
    return node.value
      .split('\n')
      .map((text, index) => new TextRun({ ...style, text, break: index ? 1 : 0 }))
  }
  const options = { ...style }
  if (node.type === 'strong') options.bold = true
  if (node.type === 'emphasis') options.italics = true
  if (node.type === 'delete') options.strike = true
  return (node.children ?? []).flatMap((child) => runs(child, options))
}

function makeTable(node) {
  const count = Math.max(...node.children.map((row) => row.children.length))
  const weights = Array.from({ length: count }, (_, index) => {
    const lengths = node.children.map((row) => runsText(row.children[index]).length)
    return Math.sqrt(Math.min(60, Math.max(5, ...lengths)))
  })
  const total = weights.reduce((a, b) => a + b, 0)
  const widths = weights.map((w) => Math.floor((pageWidth * w) / total))
  widths[count - 1] += pageWidth - widths.reduce((a, b) => a + b, 0)
  return new Table({
    width: { size: pageWidth, type: WidthType.DXA },
    columnWidths: widths,
    layout: TableLayoutType.FIXED,
    borders: borders('BBCAD6'),
    margins: { top: 80, bottom: 80, left: 100, right: 100 },
    rows: node.children.map(
      (row, i) =>
        new TableRow({
          tableHeader: i === 0,
          children: widths.map(
            (width, j) =>
              new TableCell({
                width: { size: width, type: WidthType.DXA },
                shading: { fill: i === 0 ? 'E6EDF3' : i % 2 ? 'FFFFFF' : 'F7F9FB' },
                children: [
                  new Paragraph({
                    children: runs(row.children[j] ?? {}, { size: 21, bold: i === 0 }),
                    spacing: { before: 0, after: 0 },
                    keepNext: i === 0,
                    alignment: node.align?.[j] === 'right' ? AlignmentType.RIGHT : AlignmentType.LEFT,
                  }),
                ],
              }),
          ),
        }),
    ),
  })
}

function runsText(node) {
  return node?.value ?? node?.children?.map(runsText).join('') ?? ''
}

export function buildDocument(project, markdown) {
  const title = label(project.name) || '未命名项目'
  const root = fromMarkdown(textOnly(markdown), {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  })
  const blocks = cover(project)
  const numbering = []
  function add(node, depth = 0, marker = {}) {
    if (node.type === 'table') {
      blocks.push(makeTable(node), new Paragraph({ spacing: { after: 0, before: 0, line: 100 } }))
      return
    }
    if (node.type === 'list') {
      const reference = 'list' + numbering.length
      const level = Math.min(8, depth)
      if (node.ordered)
        numbering.push({
          reference,
          levels: [
            {
              level: 0,
              format: LevelFormat.DECIMAL,
              text: '%1.',
              start: node.start ?? 1,
              alignment: AlignmentType.LEFT,
              style: { paragraph: { indent: { left: (level + 1) * 420, hanging: 360 } } },
            },
          ],
        })
      const itemMarker = node.ordered ? { numbering: { reference, level: 0 } } : { bullet: { level } }
      for (const item of node.children)
        item.children.forEach((child, index) => add(child, depth + 1, index === 0 ? itemMarker : {}))
      return
    }
    if (node.type === 'blockquote') {
      node.children.forEach((child) => add(child, depth, { indent: { left: 360 } }))
      return
    }
    if (node.type === 'heading') {
      const level = node.depth
      blocks.push(
        new Paragraph({
          heading: HeadingLevel['HEADING_' + level],
          keepNext: true,
          spacing: { before: 240, after: 120, line: 300, lineRule: LineRuleType.AUTO },
          children: runs(node, {
            font,
            bold: true,
            color: '000000',
            size: headingSizes[level - 1],
          }),
        }),
      )
      return
    }
    if (node.type === 'paragraph' || node.type === 'code' || node.type === 'html') {
      blocks.push(
        new Paragraph({
          ...marker,
          children: runs(node, bodyText),
          spacing: bodySpacing,
          widowControl: true,
        }),
      )
    }
  }
  for (const node of root.children) add(node)
  blocks.push(
    pageBreak(),
    // Word ignores space-after on a page break. Reserve space on the warning page itself.
    new Paragraph({
      keepNext: true,
      spacing: { line: 3300, lineRule: LineRuleType.EXACT, before: 0, after: 0 },
    }),
    warningBox(),
  )
  return new Document({
    title,
    creator: 'AI投标方案生成工作台',
    styles: {
      default: {
        document: {
          run: bodyText,
          paragraph: { spacing: bodySpacing },
        },
        ...Object.fromEntries(
          headingSizes.map((size, index) => [
            'heading' + (index + 1),
            { run: { ...bodyText, bold: true, size } },
          ]),
        ),
      },
    },
    numbering: { config: numbering },
    sections: [
      {
        properties: {
          titlePage: true,
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: 1440, bottom: 1440, left: 1413, right: 1413 },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [new TextRun({ children: [PageNumber.CURRENT], size: 20 })],
              }),
            ],
          }),
        },
        children: blocks,
      },
    ],
  })
}

export function toWordStream(project, markdown) {
  return Packer.toStream(buildDocument(project, markdown))
}

export function toWordBlob(project, markdown) {
  return Packer.toBlob(buildDocument(project, markdown))
}
