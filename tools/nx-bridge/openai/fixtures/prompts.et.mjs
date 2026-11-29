/**
 * Estonian prompt fixtures (eestikeelsed näidispäringud).
 * Identifiers stay English; only message text is Estonian.
 */

export const ET_SYSTEM = 'Sa oled lühike ja täpne assistent. Vasta lühikeste lausetega.'

export const ET_PROMPTS = Object.freeze([
  Object.freeze({
    id: 'et.summary',
    messages: Object.freeze([
      { role: 'system', content: ET_SYSTEM },
      { role: 'user', content: 'Palun tee koosoleku kokkuvõte ja loetle lahtised küsimused.' },
    ]),
  }),
  Object.freeze({
    id: 'et.plan',
    messages: Object.freeze([
      { role: 'system', content: ET_SYSTEM },
      { role: 'user', content: 'Kirjuta lühike plaan, kuidas projekt täna lõpetada.' },
    ]),
  }),
  Object.freeze({
    id: 'et.followup',
    messages: Object.freeze([
      { role: 'system', content: ET_SYSTEM },
      { role: 'user', content: 'Mis muutus väljalaske kontrollnimekirjas?' },
      { role: 'assistant', content: 'Lisati kaks sammu: eelvaate kontroll ja tagasipööramise harjutus.' },
      { role: 'user', content: 'Selgita, miks tagasipööramise harjutus on oluline.' },
    ]),
  }),
  Object.freeze({
    id: 'et.greeting',
    messages: Object.freeze([{ role: 'user', content: 'Tere! Kas sa saad mul aidata ülesanded järjestada?' }]),
  }),
])

export function etPrompt(id) {
  const p = ET_PROMPTS.find((x) => x.id === id)
  return p ? p.messages.map((m) => ({ ...m })) : null
}
