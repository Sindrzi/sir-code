// What an artifact is made of, the same on the computer and in the cloud: its
// page, slide deck or Word file, its name and its kind.

export const ARTIFACT_DIR = '.sircode/artifacts'
/** A folder with this file describes itself. */
export const ARTIFACT_MANIFEST = 'artifact.json'

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

/** A page in the app's own look, around the body the agent wrote. */
export const artifactPage = (title, body, description = '') => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light; }
  body { margin: 0; padding: 40px 28px 64px; background: #faf9f7; color: #23211d; font: 16px/1.65 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 760px; margin: 0 auto; }
  h1 { font-size: 30px; line-height: 1.2; letter-spacing: -0.02em; margin: 0 0 8px; }
  h2 { font-size: 20px; margin: 32px 0 10px; }
  h3 { font-size: 16px; margin: 24px 0 8px; }
  p, li { max-width: 68ch; }
  .lede { margin: 0 0 28px; color: #6d675d; font-size: 15px; }
  a { color: #8a5a19; }
  code { background: #efede8; border-radius: 5px; padding: 1px 5px; font: 0.9em ui-monospace, "Cascadia Code", Menlo, monospace; }
  pre { background: #24211c; color: #f3eee4; border-radius: 10px; padding: 14px 16px; overflow: auto; }
  pre code { background: none; padding: 0; color: inherit; }
  table { border-collapse: collapse; width: 100%; margin: 16px 0; font-size: 14px; }
  th, td { border-bottom: 1px solid #e2ded7; padding: 8px 10px; text-align: left; }
  th { color: #6d675d; font-weight: 600; }
  blockquote { margin: 16px 0; padding: 2px 16px; border-left: 3px solid #d8c9ae; color: #6d675d; }
  img, video { max-width: 100%; height: auto; border-radius: 8px; }
  hr { border: 0; border-top: 1px solid #e2ded7; margin: 28px 0; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
${description ? `<p class="lede">${escapeHtml(description)}</p>` : ''}
${body}
</main>
</body>
</html>
`

export const artifactSlug = (value) =>
  String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    // Windows reads these as devices, also with an ending.
    .replace(/^(con|prn|aux|nul|com\d|lpt\d)$/, '$1-artifact') || 'artifact'

export const artifactKindOf = (file) => {
  const ext = /\.[^./\\]+$/.exec(file)?.[0].toLowerCase() ?? ''
  if (ext === '.html' || ext === '.htm') return 'page'
  if (ext === '.pdf') return 'pdf'
  if (ext === '.docx' || ext === '.doc') return 'document'
  if (ext === '.pptx' || ext === '.ppt' || ext === '.key') return 'slides'
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) return 'image'
  if (['.md', '.txt', '.csv', '.json'].includes(ext)) return 'text'
  return 'file'
}

export const humanArtifactTitle = (value) => String(value).replace(/[-_]+/g, ' ').replace(/\.[^.]+$/, '').replace(/\b\w/g, (char) => char.toUpperCase())

function starterPage(title) {
  return [
    `<h2>${escapeHtml(title)}</h2>`,
    '<p>Start writing here, or ask Sir Code to fill this page. It lives in <code>.sircode/artifacts</code> and can use extra files beside it: stylesheets, scripts, images and fonts.</p>',
  ].join('\n')
}

function slidesHtml(title, description, slides) {
  const list = slides.length
    ? slides
    : [{ title, body: description || 'Ask Sir Code to write this presentation.' }, { title: 'Second slide', body: 'Add points, quotes or a chart.' }, { title: 'Third slide', body: 'Export to PDF when it is ready.' }]
  const rendered = list
    .map((slide, index) => {
      const heading = escapeHtml(typeof slide?.title === 'string' ? slide.title : `Slide ${index + 1}`)
      const body = typeof slide?.html === 'string' ? slide.html : `<p>${escapeHtml(typeof slide?.body === 'string' ? slide.body : '')}</p>`
      return `<section class="slide"><span class="number">${index + 1} / ${list.length}</span><h1>${heading}</h1>${body}</section>`
    })
    .join('\n')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; }
  body { background: #171614; color: #f5f1e8; font: 28px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  .deck { height: 100%; }
  .slide { display: none; height: 100%; padding: 8vh 9vw; flex-direction: column; justify-content: center; background: radial-gradient(1200px 700px at 15% 10%, #2c2924 0%, #171614 60%); }
  .slide.active { display: flex; }
  .slide h1 { font-size: clamp(34px, 5vw, 64px); line-height: 1.1; letter-spacing: -0.03em; margin: 0 0 24px; }
  .slide p, .slide li { max-width: 60ch; color: #d9d2c4; }
  .slide ul { padding-left: 1.2em; }
  .slide code { background: #2f2b25; border-radius: 6px; padding: 2px 7px; font-size: 0.8em; }
  .number { position: fixed; right: 28px; bottom: 22px; font-size: 13px; letter-spacing: 0.08em; color: #8d8577; }
  .progress { position: fixed; left: 0; bottom: 0; height: 3px; background: #d9b06a; transition: width .2s; }
  @media print {
    body { background: #171614; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .deck { height: auto; }
    .slide { display: flex !important; height: 100vh; break-after: page; page-break-after: always; }
    .number, .progress { display: none; }
  }
</style></head>
<body><main class="deck">${rendered}</main><div class="progress"></div>
<script>
  const slides = [...document.querySelectorAll('.slide')]
  const progress = document.querySelector('.progress')
  let at = 0
  const show = (index) => {
    at = Math.max(0, Math.min(slides.length - 1, index))
    slides.forEach((slide, i) => slide.classList.toggle('active', i === at))
    progress.style.width = ((at + 1) / slides.length) * 100 + '%'
  }
  addEventListener('keydown', (event) => {
    if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(event.key)) { event.preventDefault(); show(at + 1) }
    if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(event.key)) { event.preventDefault(); show(at - 1) }
    if (event.key === 'Home') show(0)
    if (event.key === 'End') show(slides.length - 1)
  })
  show(0)
</script></body></html>`
}

// A tiny ZIP writer (stored entries) for the Word file, so the app needs no
// extra package to make a .docx.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()
const crc32 = (bytes) => {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
/** Little-endian numbers, each as [bytes, value]. */
const numbers = (...fields) => {
  const bytes = []
  for (const [size, value] of fields) for (let at = 0; at < size; at++) bytes.push((value >>> (8 * at)) & 0xff)
  return Uint8Array.from(bytes)
}
function zipStore(files) {
  const encoder = new TextEncoder()
  const locals = []
  const central = []
  let offset = 0
  const now = new Date()
  const time = ((now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2)) & 0xffff
  const date = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff
  for (const file of files) {
    const name = encoder.encode(file.name)
    const data = encoder.encode(file.data)
    const facts = [[2, time], [2, date], [4, crc32(data)], [4, data.length], [4, data.length], [2, name.length], [2, 0]]
    const local = numbers([4, 0x04034b50], [2, 20], [2, 0], [2, 0], ...facts)
    locals.push(local, name, data)
    central.push(numbers([4, 0x02014b50], [2, 20], [2, 20], [2, 0], [2, 0], ...facts, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]), name)
    offset += local.length + name.length + data.length
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0)
  const parts = [...locals, ...central, numbers([4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, centralSize], [4, offset], [2, 0])]
  const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    whole.set(part, at)
    at += part.length
  }
  return whole
}

const xmlText = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char])

/** A Word file of Markdown headings, bullets and paragraphs. */
function docxOf(title, text) {
  const paragraphs = []
  const source = text.trim() ? text.replace(/\r\n?/g, '\n').split('\n') : ['Ask Sir Code to write this document, or edit it on your computer.']
  paragraphs.push(`<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t xml:space="preserve">${xmlText(title)}</w:t></w:r></w:p>`)
  for (const raw of source) {
    const line = raw.trimEnd()
    if (!line.trim()) continue
    const heading = /^(#{1,3})\s+(.*)$/.exec(line)
    if (heading) {
      const level = heading[1].length
      paragraphs.push(`<w:p><w:pPr><w:pStyle w:val="Heading${level}"/></w:pPr><w:r><w:t xml:space="preserve">${xmlText(heading[2])}</w:t></w:r></w:p>`)
      continue
    }
    const bullet = /^[-*]\s+(.*)$/.exec(line)
    if (bullet) {
      paragraphs.push(`<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t xml:space="preserve">${xmlText(bullet[1])}</w:t></w:r></w:p>`)
      continue
    }
    paragraphs.push(`<w:p><w:r><w:t xml:space="preserve">${xmlText(line.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`(.+?)`/g, '$1'))}</w:t></w:r></w:p>`)
  }
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="48"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/></w:style></w:styles>`
  const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>`
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`
  const documentRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>`
  return zipStore([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rels },
    { name: 'word/document.xml', data: document },
    { name: 'word/styles.xml', data: styles },
    { name: 'word/numbering.xml', data: numbering },
    { name: 'word/_rels/document.xml.rels', data: documentRels },
  ])
}

/** The one file a new artifact of this kind starts with. */
export function artifactContent({ title, kind, description, slides, text, html }) {
  if (kind === 'document') return { entry: 'document.docx', content: docxOf(title, typeof text === 'string' ? text : '') }
  if (kind === 'slides') return { entry: 'index.html', content: slidesHtml(title, description, Array.isArray(slides) ? slides : []) }
  return { entry: 'index.html', content: artifactPage(title, typeof html === 'string' && html.trim() ? html : starterPage(title), description) }
}
