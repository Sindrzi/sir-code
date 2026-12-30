// Whether the input of a tool call fits the schema the tool was offered with.
// Validators from packages build code at run time, which a Worker does not
// allow; this knows the words the app's own tools use, and lets others pass.

type Schema = Record<string, unknown>
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

const typeOf = (value: unknown) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value)
const isType = (value: unknown, type: unknown) => (type === 'integer' ? Number.isInteger(value) : typeOf(value) === type)
const NAMES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']

/** What is wrong with a value, as a sentence that names the place, or null when it fits. */
export function misfit(schema: unknown, value: unknown, place = ''): string | null {
  if (!isRecord(schema)) return null
  const at = place || 'The input'
  const inside = (key: string | number) => (typeof key === 'number' ? `${place}[${key}]` : place ? `${place}.${key}` : key)
  const types = (Array.isArray(schema.type) ? schema.type : [schema.type]).filter((type) => NAMES.includes(type as string))
  if (types.length && !types.some((type) => isType(value, type))) return `${at} has to be ${types.join(' or ')}, not ${typeOf(value)}.`
  if (Array.isArray(schema.enum) && !schema.enum.includes(value) && !isRecord(value)) return `${at} has to be one of ${schema.enum.map((entry) => JSON.stringify(entry)).join(', ')}.`
  const choices = list(schema.anyOf ?? schema.oneOf)
  if (choices.length && choices.every((choice) => misfit(choice, value, place))) return choices.length === 1 ? misfit(choices[0], value, place) : `${at} fits none of the forms it may have.`
  for (const part of list(schema.allOf)) {
    const wrong = misfit(part, value, place)
    if (wrong) return wrong
  }
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const wrong = misfit(schema.items, item, inside(index))
      if (wrong) return wrong
    }
  }
  if (!isRecord(value)) return null
  const properties = (isRecord(schema.properties) ? schema.properties : {}) as Record<string, Schema>
  const missing = list(schema.required).find((key) => typeof key === 'string' && value[key] === undefined)
  if (missing) return `${inside(missing as string)} is missing.`
  for (const [key, item] of Object.entries(value)) {
    const known = Object.hasOwn(properties, key)
    if (!known && schema.additionalProperties === false) return `${inside(key)} is not a field of this tool.`
    const wrong = misfit(known ? properties[key] : schema.additionalProperties, item, inside(key))
    if (wrong) return wrong
  }
  return null
}
