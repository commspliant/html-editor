import { queryPageShell } from './page'

const PLAIN_DIV_BLOCK_CHILD =
  'table, ul, ol, blockquote, pre, hr, div[data-page], div[data-page-bg]'

function isPlainDivCandidate(el: HTMLElement): boolean {
  if (el.tagName.toLowerCase() !== 'div') return false
  if (el.attributes.length > 0) return false
  return !el.querySelector(PLAIN_DIV_BLOCK_CHILD)
}

/** Normalize loose text and plain divs into paragraphs (blog/Lexicon, no page shell). */
export function normalizeBlogVisualBlocks(root: HTMLElement): boolean {
  if (queryPageShell(root)) return false
  let changed = false
  for (const child of [...root.childNodes]) {
    if (child.nodeType !== Node.TEXT_NODE) continue
    const text = child.textContent ?? ''
    if (!text.trim()) continue
    const paragraph = root.ownerDocument.createElement('p')
    root.insertBefore(paragraph, child)
    paragraph.appendChild(child)
    changed = true
  }
  for (const child of [...root.children]) {
    if (!(child instanceof HTMLElement) || !isPlainDivCandidate(child)) continue
    const paragraph = root.ownerDocument.createElement('p')
    paragraph.innerHTML = child.innerHTML
    child.replaceWith(paragraph)
    changed = true
  }
  return changed
}

/** Prefer `<p>` for Enter in contenteditable surfaces without a page shell. */
export function preferParagraphSeparatorOnFocus(root: HTMLElement): void {
  if (queryPageShell(root)) return
  try {
    document.execCommand('defaultParagraphSeparator', false, 'p')
  } catch {
    /* unsupported */
  }
}