import { describe, expect, it } from 'vitest'
import { origenDeLaApp } from './origen'
import { scopesDelLogin } from '@/lib/meta-leads/oauth'

describe('origenDeLaApp', () => {
  it('acepta apps propias y subdominios de wiocompany.com', () => {
    expect(origenDeLaApp('https://broker.wiocompany.com')).toBe('https://broker.wiocompany.com')
    expect(origenDeLaApp('https://app-susan.vercel.app/algo')).toBe('https://app-susan.vercel.app')
  })
  it('rechaza orígenes ajenos, http y basura', () => {
    expect(origenDeLaApp('https://malo.example.com')).toBeNull()
    expect(origenDeLaApp('http://broker.wiocompany.com')).toBeNull()
    expect(origenDeLaApp('no-es-url')).toBeNull()
    expect(origenDeLaApp(null)).toBeNull()
  })
})

describe('scopesDelLogin', () => {
  it('las apps no piden leads_retrieval; los ajustes del CRM sí', () => {
    expect(scopesDelLogin()).not.toContain('leads_retrieval')
    expect(scopesDelLogin()).toContain('pages_messaging')
    expect(scopesDelLogin(true)).toContain('leads_retrieval')
  })
})
