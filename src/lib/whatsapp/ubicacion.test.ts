import { describe, expect, it } from 'vitest'

import { textoDeUbicacion, validateSendMessageParams } from './send-message'

describe('ubicación nativa', () => {
  it('acepta lat/lng válidos', () => {
    expect(() => validateSendMessageParams({
      messageType: 'location',
      location: { latitude: -15.4978232, longitude: -70.1590152, name: 'Las Rocas' },
    })).not.toThrow()
  })
  it('rechaza sin coordenadas o fuera de rango', () => {
    expect(() => validateSendMessageParams({ messageType: 'location' })).toThrow()
    expect(() => validateSendMessageParams({ messageType: 'location', location: { latitude: 120, longitude: 0 } })).toThrow()
  })
  it('guarda el mismo formato que las ubicaciones que llegan', () => {
    expect(textoDeUbicacion({ latitude: -15.5, longitude: -70.1, name: 'Las Rocas', address: 'Juliaca' }))
      .toBe('Las Rocas - Juliaca - -15.5,-70.1')
  })
})
