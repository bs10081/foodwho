import { describe, expect, it } from 'vitest'

describe('runtime networking spike', () => {
  it('node:net connect exists', async () => {
    const net = await import('node:net')
    expect(typeof net.connect).toBe('function')
  })

  it('node:tls connect exists?', async () => {
    try {
      const tls = await import('node:tls')
      console.log('tls.connect type:', typeof tls.connect)
      expect(typeof tls.connect).toBe('function')
    } catch (err) {
      console.log('node:tls unavailable:', String(err))
      throw err
    }
  })

  it('nodemailer transport constructible', async () => {
    const { createTransport } = await import('nodemailer')
    const t = createTransport({ host: '127.0.0.1', port: 2525, secure: false })
    expect(typeof t.sendMail).toBe('function')
  })
})
