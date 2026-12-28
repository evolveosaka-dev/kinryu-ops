import { describe, expect, it } from 'vitest'
import { SETUP_LOCALES, setupMail } from '../../supabase/functions/_shared/setupMail'
import { PUSH_LOCALES } from '../../supabase/functions/_shared/pushText'

describe('setupMail', () => {
  it('has every app language, with the name, the link and nothing left to fill', () => {
    expect([...SETUP_LOCALES].sort()).toEqual([...PUSH_LOCALES].sort())
    for (const l of SETUP_LOCALES) {
      const m = setupMail(l, 'アン', 'https://app.example/#/')
      expect(m.text).toContain('アン')
      expect(m.text).toContain('https://app.example/#/')
      expect(m.text).toContain('https://app.example/guide/iphone.mp4')
      expect(m.text).toContain('https://app.example/guide/android.mp4')
      expect(m.subject + m.text).not.toMatch(/[{}]/)
    }
    expect(setupMail('xx', 'アン', 'u').subject).toBe(setupMail('ja', 'アン', 'u').subject)
  })
})
