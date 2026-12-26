// Only loaded for messages containing math. No global auto-render or persistent macros.
import katex from './katex/katex.js'
import './katex/contrib/mhchem.js'

// KaTeX prints an untrusted command in red when trust is false. Prefer to keep
// the user's complete original expression for unsupported commands instead.
const unsupported=/\\(?:href|url|includegraphics|html\w*|class|style|cssId|def|edef|gdef|xdef|let|futurelet|global|newcommand|renewcommand|providecommand|expandafter|csname|require|input|include|catcode)\b/i
export function renderFormula(tex,display,node) {
  if (!tex.trim() || tex.length>4096 || unsupported.test(tex)) return false
  const options={
    displayMode:display,output:'htmlAndMathml',throwOnError:true,trust:false,
    strict:'error',maxExpand:500,maxSize:16,macros:Object.create(null)
  }
  try {
    if (!node) return katex.renderToString(tex,options)
    katex.render(tex,node,options)
    return true
  } catch {
    return false
  }
}
