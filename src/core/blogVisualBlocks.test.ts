// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { normalizeBlogVisualBlocks } from './blogVisualBlocks'

describe('normalizeBlogVisualBlocks', () => {
  it('wraps a top-level text node in a paragraph', () => {
    const root = document.createElement('div')
    root.appendChild(document.createTextNode('Hello'))

    expect(normalizeBlogVisualBlocks(root)).toBe(true)
    expect(root.innerHTML).toBe('<p>Hello</p>')
  })

  it('converts a plain div to a paragraph', () => {
    const root = document.createElement('div')
  root.innerHTML = 'Hello<div>World</div>'

    normalizeBlogVisualBlocks(root)
    expect(root.querySelectorAll('p')).toHaveLength(2)
    expect(root.textContent).toBe('HelloWorld')
  })
})