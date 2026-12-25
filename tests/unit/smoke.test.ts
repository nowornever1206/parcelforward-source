import { describe, expect, test } from 'vitest'

// Smoke test: confirms the unit-test tooling runs. It contains no business logic.
describe('test tooling', () => {
  test('runs a TypeScript test', () => {
    expect(1 + 1).toBe(2)
  })

  test('has a DOM available for component tests', () => {
    document.body.innerHTML = '<p id="x">hello</p>'
    expect(document.getElementById('x')?.textContent).toBe('hello')
  })
})
