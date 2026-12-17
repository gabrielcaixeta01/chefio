#!/usr/bin/env node
// Confere as migrations sem precisar de banco. Roda no CI e na mão:
//   node scripts/check-migrations.mjs
//
// Regras:
//  1. nome no formato NNNNN_descricao.sql;
//  2. sequência contínua, sem número repetido nem buraco;
//  3. a partir da 00027, `revoke execute ... from anon, authenticated` tem que
//     incluir `public` — revogar só dos dois deixa PUBLIC com o grant e a função
//     continua chamável por /rest/v1/rpc (incidente corrigido na 00027).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = 'supabase/migrations'
const erros = []
const arquivos = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()

let esperado = 1
for (const f of arquivos) {
  const m = f.match(/^(\d{5})_[a-z0-9_]+\.sql$/)
  if (!m) { erros.push(`${f}: nome fora do padrão NNNNN_descricao.sql`); continue }
  const n = Number(m[1])
  if (n < esperado) erros.push(`${f}: número repetido (${m[1]})`)
  else if (n > esperado) erros.push(`${f}: buraco na sequência — esperado ${String(esperado).padStart(5, '0')}`)
  esperado = n + 1

  if (n >= 27) {
    const sql = readFileSync(join(dir, f), 'utf8').replace(/--[^\n]*/g, '')
    for (const r of sql.matchAll(/revoke\s+execute\s+on\s+function[^;]*?\bfrom\b([^;]*);/gi)) {
      const alvo = r[1].toLowerCase()
      if (alvo.includes('authenticated') && !alvo.includes('public')) {
        erros.push(`${f}: revoke execute de authenticated sem \`public\` — "${r[0].replace(/\s+/g, ' ').slice(0, 90)}"`)
      }
    }
  }
}

if (erros.length) {
  console.error('Migrations com problema:\n - ' + erros.join('\n - '))
  process.exit(1)
}
console.log(`${arquivos.length} migrations ok (00001..${String(esperado - 1).padStart(5, '0')})`)
