/** Tool definitions used by tests. Function-tool shape of the public API. */

export const WEATHER_TOOL = Object.freeze({
  type: 'function',
  function: {
    name: 'get_weather',
    description: 'Current weather for a city',
    parameters: {
      type: 'object',
      properties: {
        city: { type: 'string', minLength: 2, maxLength: 40 },
        unit: { type: 'string', enum: ['celsius', 'fahrenheit'] },
      },
      required: ['city', 'unit'],
      additionalProperties: false,
    },
  },
})

export const CALENDAR_TOOL = Object.freeze({
  type: 'function',
  function: {
    name: 'list_meetings',
    description: 'List calendar meetings on a date',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', format: 'date' },
        limit: { type: 'integer', minimum: 1, maximum: 20 },
        include_declined: { type: 'boolean' },
      },
      required: ['date'],
    },
  },
})

export const TASKS_TOOL = Object.freeze({
  type: 'function',
  function: {
    name: 'create_task_preview',
    description: 'Preview a task for the board without saving it',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 3, maxLength: 80 },
        labels: { type: 'array', items: { type: 'string', enum: ['bug', 'feature', 'chore'] }, minItems: 1, maxItems: 3, uniqueItems: true },
        priority: { type: 'integer', minimum: 0, maximum: 4 },
        estimate: { anyOf: [{ type: 'number', minimum: 0.5, maximum: 40 }, { type: 'null' }] },
      },
      required: ['title', 'labels'],
      additionalProperties: false,
    },
  },
})

export const ALL_TOOLS = Object.freeze([WEATHER_TOOL, CALENDAR_TOOL, TASKS_TOOL])

export function tools(...list) {
  return list.map((t) => JSON.parse(JSON.stringify(t)))
}
