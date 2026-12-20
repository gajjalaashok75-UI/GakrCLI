import { marked, type Token, type Tokens } from 'marked'

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function renderInline(tokens: Token[] | undefined): string {
  if (!tokens) return ''
  return tokens.map(renderToken).join('')
}

function renderToken(token: Token): string {
  switch (token.type) {
    case 'text':
      return escapeHtml((token as Tokens.Text).text)
    case 'strong':
      return `<b>${renderInline((token as Tokens.Strong).tokens)}</b>`
    case 'em':
      return `<i>${renderInline((token as Tokens.Em).tokens)}</i>`
    case 'del':
      return `<s>${renderInline((token as Tokens.Del).tokens)}</s>`
    case 'codespan':
      return `<code>${escapeHtml((token as Tokens.Codespan).text)}</code>`
    case 'link': {
      const t = token as Tokens.Link
      return `<a href="${escapeHtml(t.href)}">${renderInline(t.tokens)}</a>`
    }
    case 'image': {
      const t = token as Tokens.Image
      return escapeHtml(t.text || t.href)
    }
    case 'br':
      return '\n'
    case 'html':
      return escapeHtml((token as Tokens.HTML).text ?? (token as any).raw ?? '')
    default:
      // Fallback: use raw text if present.
      return escapeHtml((token as any).raw ?? (token as any).text ?? '')
  }
}

export function markdownToTelegramHtml(markdown: string): string {
  const tokens = marked.lexer(markdown ?? '')
  const out: string[] = []
  for (const token of tokens) {
    switch (token.type) {
      case 'paragraph':
        out.push(renderInline((token as Tokens.Paragraph).tokens))
        out.push('\n\n')
        break
      case 'heading': {
        const t = token as Tokens.Heading
        out.push(`<b>${renderInline(t.tokens)}</b>`)
        out.push('\n\n')
        break
      }
      case 'code': {
        const t = token as Tokens.Code
        out.push(`<pre>${escapeHtml(t.text)}</pre>`)
        out.push('\n\n')
        break
      }
      case 'blockquote': {
        const t = token as Tokens.Blockquote
        const inner = (t.tokens ?? [])
          .map(tok => (tok.type === 'paragraph' ? renderInline((tok as Tokens.Paragraph).tokens) : renderToken(tok)))
          .join('\n')
        out.push(`<blockquote>${inner}</blockquote>`)
        out.push('\n\n')
        break
      }
      case 'list': {
        const t = token as Tokens.List
        const items = (t.items ?? []).map(item => {
          const text = (item.tokens ?? [])
            .map(tok => (tok.type === 'text' ? escapeHtml((tok as Tokens.Text).text) : renderToken(tok)))
            .join('')
          const bullet = t.ordered ? `${(item as any).index ?? ''}. ` : '• '
          return `${bullet}${text}`
        })
        out.push(items.join('\n'))
        out.push('\n\n')
        break
      }
      case 'hr':
        out.push('---\n\n')
        break
      case 'space':
        out.push('\n')
        break
      case 'html':
        out.push(escapeHtml((token as Tokens.HTML).text ?? (token as any).raw ?? ''))
        out.push('\n')
        break
      case 'table': {
        // Render a simple text table.
        const t = token as Tokens.Table
        const header = t.header.map(h => renderInline(h.tokens)).join(' | ')
        const rows = t.rows.map(r => r.map(c => renderInline(c.tokens)).join(' | ')).join('\n')
        out.push(`${header}\n${rows}\n\n`)
        break
      }
      default:
        out.push(renderToken(token))
        out.push('\n')
        break
    }
  }
  return out.join('').trim()
}