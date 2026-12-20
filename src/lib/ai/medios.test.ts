import { describe, it, expect } from 'vitest'
import { mediosEnTexto, tipoDeMedio, urlsDeMedios } from './medios'
import { buildSystemPrompt } from './defaults'
import { parseGeneration } from './generate'

const ROCAS = {
  nombre: 'Residencial Las Rocas',
  archivos: [
    { tipo: 'imagen', titulo: 'Plano de lotes', url: 'https://broker.wiocompany.com/assets/lotes/las-rocas/plano.jpg' },
    { tipo: 'video', titulo: 'Video de Las Rocas', url: 'https://broker.wiocompany.com/assets/lotes/las-rocas/video.mp4' },
  ],
  enlaces: [{ titulo: 'Ficha del proyecto', url: 'https://broker.wiocompany.com/proyecto.html?id=las-rocas' }],
}

describe('medios que la IA puede mandar como archivo', () => {
  it('reconoce fotos, videos y PDF solo por https', () => {
    expect(tipoDeMedio('https://x.com/a/plano.JPG?v=2')).toBe('image')
    expect(tipoDeMedio('https://x.com/v.mp4')).toBe('video')
    expect(tipoDeMedio('https://x.com/brochure.pdf')).toBe('document')
    expect(tipoDeMedio('http://x.com/a.jpg')).toBeNull()
    expect(tipoDeMedio('https://x.com/proyecto.html')).toBeNull()
  })

  it('saca las URLs de archivos de lo que escribió el equipo', () => {
    expect(urlsDeMedios('Brochure: https://x.com/b.pdf. Web: https://x.com y foto https://x.com/f.png'))
      .toEqual(['https://x.com/b.pdf', 'https://x.com/f.png'])
  })

  it('arma la sección del prompt y la lista permitida', () => {
    const m = mediosEnTexto([ROCAS], ['https://x.com/brochure.pdf'])
    expect(m.texto).toContain('foto «Plano de lotes»: [[ENVIAR:https://broker.wiocompany.com/assets/lotes/las-rocas/plano.jpg]]')
    expect(m.texto).toContain('video «Video de Las Rocas»')
    expect(m.texto).toContain('enlace (se escribe en el texto, no es archivo) «Ficha del proyecto»')
    expect([...m.permitidos.keys()]).toEqual([
      'https://broker.wiocompany.com/assets/lotes/las-rocas/plano.jpg',
      'https://broker.wiocompany.com/assets/lotes/las-rocas/video.mp4',
      'https://x.com/brochure.pdf',
    ])
  })

  it('el prompt solo enseña a mandar archivos si hay alguno', () => {
    const con = buildSystemPrompt({ userPrompt: 'x', mode: 'auto_reply', medios: mediosEnTexto([ROCAS]).texto })
    expect(con).toContain('SENDING PHOTOS, VIDEOS AND PDFs')
    expect(buildSystemPrompt({ userPrompt: 'x', mode: 'auto_reply' })).not.toContain('SENDING PHOTOS')
    expect(buildSystemPrompt({ userPrompt: 'x', mode: 'draft', medios: 'a' })).not.toContain('SENDING PHOTOS')
  })

  it('el sello ENVIAR sale del texto y queda en la lista', () => {
    const r = parseGeneration('Te envío el plano de lotes.\n[[ENVIAR:https://x.com/plano.jpg]] [[ENVIAR:https://x.com/plano.jpg]]\n[[ENVIAR: https://x.com/v.mp4 ]]')
    expect(r.text).toBe('Te envío el plano de lotes.')
    expect(r.medios).toEqual(['https://x.com/plano.jpg', 'https://x.com/v.mp4'])
  })

  it('el prompt enseña el trato: corto, una pregunta, sin mayúsculas', () => {
    const p = buildSystemPrompt({ userPrompt: null, mode: 'auto_reply' })
    expect(p).toContain('1–4 short lines')
    expect(p).toContain('ONE question')
    expect(p).toContain('Never write in ALL CAPS')
  })
})
