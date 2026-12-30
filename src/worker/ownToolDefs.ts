// The definitions of the tools that make the person's own tools.

import { OWN_METHODS, OWN_PLACES, OWN_TYPES } from '../shared/ownTools'
import type { ToolDef } from './tools'

const parameters = (where: boolean) => ({
  type: 'array',
  description: where ? 'What a call can fill in.' : 'For a program: what a call can fill in. The program gets them as one JSON object on stdin.',
  items: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'The name the API or program expects.' },
      type: { type: 'string', enum: OWN_TYPES },
      description: { type: 'string', description: 'What to give, with the format and an example.' },
      required: { type: 'boolean' },
      ...(where ? { in: { type: 'string', enum: OWN_PLACES, description: 'Where it goes. Default: path when {name} is in the path, else query for GET and DELETE, body (JSON) for the others.' } } : {}),
    },
    required: ['name', 'type', 'description'],
  },
})

const DEFINITION = {
  description: { type: 'string', description: 'What the tool is for, in English. If the person writes in another language, add a sentence in it, so a search finds it either way.' },
  address: { type: 'string', description: 'For an API: the base address, e.g. "https://api.example.com/v1". https only, apart from localhost without a secret.' },
  secret: { type: 'string', description: 'For an API: the name of the one secret it sends, e.g. "EXAMPLE_API_KEY". Never a value.' },
  actions: {
    type: 'array',
    description: 'For an API: what it can be asked to do.',
    items: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Like "list_items": letters, digits, single _ or -, up to 32 characters.' },
        description: { type: 'string', description: 'What it does and what comes back.' },
        method: { type: 'string', enum: OWN_METHODS },
        path: { type: 'string', description: 'After the base address, with {name} for path parameters, e.g. "/items/{id}". A fixed query may follow "?".' },
        reads: { type: 'boolean', description: 'true only when it changes nothing.' },
        parameters: parameters(true),
      },
      required: ['name', 'description', 'method', 'path', 'reads'],
    },
  },
  language: { type: 'string', enum: ['javascript', 'python'], description: 'For a program. Standard library only.' },
  script: { type: 'string', description: 'For a program: the whole code. It reads one JSON object from stdin and prints its answer. Secrets are environment variables.' },
  secrets: { type: 'array', items: { type: 'string' }, description: 'For a program: the names of the secrets it gets as variables. Never values.' },
  timeout: { type: 'integer', description: 'For a program: seconds it may run, 60 by default, at most 600.' },
  parameters: parameters(false),
}
const name = { type: 'string', description: 'Small letters, digits and dashes, up to 24 characters, e.g. "weather".' }
const place = { type: 'string', enum: ['me', 'project'], description: '"me": every chat of the person. "project": only chats in this folder, kept with it.' }

export const OWN_TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'create_own_tool',
      description:
        'Makes a lasting tool of the person\'s own, for every later chat: kind "api" connects a web API that has no MCP server or connector, by describing its requests; kind "program" runs a small script. The person sees all of it and allows it. Read the skill create-tool first.',
      parameters: { type: 'object', properties: { name, kind: { type: 'string', enum: ['api', 'program'] }, for: { ...place, description: `${place.description} Default "me".` }, ...DEFINITION }, required: ['name', 'kind', 'description'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_own_tool',
      description: 'Changes one of the person\'s own tools. Give only the fields that change, each whole: actions and parameters are replaced as a list. The person sees the difference and allows the new version. Look at the tool with list_own_tools first.',
      parameters: { type: 'object', properties: { name, for: { ...place, description: 'Which one, when both exist.' }, ...DEFINITION }, required: ['name'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'test_own_tool',
      description: 'Runs one action of an own tool with example input and returns the real answer. Prefer an action that only reads; one that changes something asks the person first.',
      parameters: { type: 'object', properties: { name, action: { type: 'string', description: 'The action; a program has only "run".' }, input: { type: 'object', description: 'The example input.' } }, required: ['name'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_own_tools',
      description: 'Lists the person\'s own tools with their state and missing secrets. With a name, shows that tool\'s whole definition and program.',
      parameters: { type: 'object', properties: { name: { type: 'string', description: 'One tool to show whole.' } }, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_own_tool',
      description: 'Deletes one of the person\'s own tools, after they said yes.',
      parameters: { type: 'object', properties: { name, for: { ...place, description: 'Which one, when both exist.' } }, required: ['name'] },
    },
  },
]
