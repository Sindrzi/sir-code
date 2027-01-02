// Tools that only the cloud has, or has in its own way.

import { PYTHON_TOOL } from './phoneJobs'
import { ALL_TOOLS, type ToolDef } from './tools'

/** Tesseract is on a computer, so here a connected service has to be named. */
function serviceOcr(): ToolDef {
  const { type, function: ocr } = ALL_TOOLS.find((tool) => tool.function.name === 'image_ocr')!
  const { path, lang, table, model, engine } = ocr.parameters.properties as Record<string, Record<string, unknown>>
  return {
    type,
    function: {
      name: ocr.name,
      description:
        'Reads the text in an image or PDF with OCR, through a service the person connected in Settings → AI providers: ocrspace (free key, up to 1 MB and 3 PDF pages), cloudflare (a vision model, pictures only, free daily allowance), mistral (paid, long PDFs, Markdown). If you can see pictures, short texts are quicker to read yourself: name the file in "look" of run_python. A PDF that has real text needs no OCR: read it with pypdf in run_python.',
      parameters: {
        type: 'object',
        properties: { path, engine: { ...engine, enum: ['ocrspace', 'cloudflare', 'mistral'], description: 'Who reads.' }, lang: { ...lang, description: 'Language codes, e.g. "eng" or "pol". ocrspace finds it when left out.' }, table, model },
        required: ['path', 'engine'],
      },
    },
  }
}

/** A function, because the list of all tools may not be there yet when this file is read. */
export const cloudDefs = (): readonly ToolDef[] => [PYTHON_TOOL, serviceOcr()]
